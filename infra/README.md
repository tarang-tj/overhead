# Overhead backend (AWS)

The 3D site shows the Amazon Leo and Starlink "line" (launched, raising, on station, retired) as it is right now. This backend records it every 6 hours so the line has a history. You can see how much work is in progress, when each satellite reached its shell, and which satellites left the catalog.

```
EventBridge rate(6 h) ──> Ingest Lambda ──> CelesTrak GP + SATCAT
                              │  same line math as the site (tools/lib, web/orbit)
                              ├─> S3   raw/<date>/<hhmm>/*.json.gz   (archive, Glacier IR after 30 d)
                              │        state/<key>.json              (per-satellite stage, versioned)
                              ├─> DynamoDB  LINE#<key>   / <time>                (snapshot)
                              │             EVENTS#<key> / <time>#<norad>#<type> (line events)
                              └─> CloudWatch EMF metrics ──> alarms ──> SNS email
HTTP API (throttled, CORS to the site) ──> API Lambda ──> DynamoDB
  GET /v1/line/{leo|starlink}?days=30   GET /v1/events/{key}?limit=50   GET /v1/health
```

## Design choices
- **One source of truth for the math.** The Lambdas bundle the site's own `buildConstellation` and `classifyStage`, so the API and the 3D page cannot disagree about what "raising" means. A test checks the per-satellite stages against the site's aggregate counts.
- **CelesTrak's usage policy is enforced in infrastructure.** The ingest stops on any non-200 response, and retries are off everywhere: Lambda async retries default to 2 and EventBridge has its own delivery retries. Both are set to 0, and a test checks it.
- **A bad feed cannot rewrite history.** If the feed lost more than 20% of the fleet since the last run, the ingest refuses it. The per-satellite state is written last, so a failed run is re-diffed against the same baseline on the next one.
- **Silence alarms.** The staleness alarm treats missing data as breaching. An ingest that never runs emits nothing, and that still pages.
- **Keyless CI.** GitHub Actions on `main` assumes a role through OIDC. That role can only assume the CDK bootstrap roles.
- **cdk-nag AwsSolutions runs at synth.** Each accepted finding is acknowledged in `lib/nag-suppressions.ts` with its reason.
- **Cost.** It runs about 120 Lambda invocations a month, uses on-demand DynamoDB, and keeps gzipped archives. This stays inside the free tier. With `alertEmail` set, a $5 monthly budget emails at 80%.

## Gate
```
npm ci            # in the repo root (satellite.js) and in infra/
cd infra && npm run gate   # strict tsc, node:test (unit, ingest on real CelesTrak fixtures, CDK assertions), cdk synth + cdk-nag
```

## Deploy
```
npx cdk bootstrap
npx cdk deploy OverheadStack -c alertEmail=you@example.com
aws lambda invoke --function-name <IngestFunctionName output> /dev/stdout   # first run is the baseline
curl <ApiUrl output>/v1/health
```
For CI deploys, deploy `OverheadGithubDeploy` once. Then set the repo variable `AWS_DEPLOY_ROLE_ARN` to its output, and optionally `ALERT_EMAIL`.
