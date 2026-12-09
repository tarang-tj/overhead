# Overhead backend (AWS)

The 3D site shows the Amazon Leo and Starlink "line" (launched, raising, on station, retired) as it is right now. This backend records it every 6 hours so the line has a history. You can see how much work is in progress, when each satellite reached its shell, and which satellites left the catalog.

```
EventBridge rate(6 h) ──> Ingest Lambda ──> CelesTrak GP + SATCAT
                              │  same line math as the site (tools/lib, web/orbit)
                              ├─> S3   raw/<date>/<hhmm>/*.json.gz   (gzipped archive, Glacier IR after 30 d)
                              │        state/<key>.json              (per-satellite stage, versioned)
                              ├─> DynamoDB  LINE#<key>   / <time>                (snapshot)
                              │             EVENTS#<key> / <baseline>#<norad>#<type> (line events, retry-safe)
                              └─> CloudWatch EMF metrics ──> alarms ──> SNS email
HTTP API (2 rps, CORS to the site) ──> API Lambda ──> DynamoDB
  GET /v1/line/{leo|starlink}?days=30   GET /v1/events/{key}?limit=50   GET /v1/health
```

## Design choices
- **One source of truth for the math.** The Lambdas bundle the site's own `buildConstellation` and `classifyStage`, so the API and the 3D page cannot disagree about what "raising" means. A test checks the per-satellite stages against the site's aggregate counts.
- **CelesTrak's usage policy is enforced in infrastructure.** The ingest stops on any non-200 response, and retries are off everywhere: Lambda async retries default to 2 and EventBridge has its own delivery retries. Both are set to 0, and a test checks it.
- **A bad feed cannot rewrite history.** If the feed lost more than 20% of the fleet since the last run, the ingest refuses it. The per-satellite state is written last, so a failed run is re-diffed against the same baseline on the next one.
- **Constellations fail independently.** If one constellation fails (for example, CelesTrak renames a group), the other is still recorded. The run then throws, so the Errors alarm fires. If the plausibility check rejects a real fleet drop, a manual invoke with `{"force":["leo"]}` accepts it once.
- **Silence alarms.** Each constellation has its own staleness alarm. It uses 13 one-hour periods with missing data treated as breaching. A single 12-hour period would let CloudWatch judge on the last real datapoint, which delays the alarm to 24-36 hours.
- **Keyless CI.** Only the `aws-prod` GitHub environment can assume the deploy role through OIDC. That role can only assume the CDK bootstrap roles. The ingest role can read and put objects, but cannot delete object versions.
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
For CI deploys, deploy `OverheadGithubDeploy` once. Then create a GitHub environment `aws-prod` that is protected to `main`. Add the secret `ALERT_EMAIL` to that environment, and set the repo variable `AWS_DEPLOY_ROLE_ARN` to the stack's output.
