// CloudFormation assertions on the synthesized stacks (runs the real esbuild bundling).
import assert from "node:assert/strict";
import { test } from "node:test";
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { GithubDeployStack } from "../lib/github-deploy-stack.ts";
import { OverheadStack } from "../lib/overhead-stack.ts";
import { emfRecord, parseForce } from "../lambda/ingest/handler.ts";

const env = { account: "111111111111", region: "us-west-2" };
const synth = (alertEmail?: string) => {
  const app = new App();
  return Template.fromStack(new OverheadStack(app, "T", { env, allowedOrigins: ["https://tarangj.com"], alertEmail }));
};
const t = synth();

test("two arm64 Lambdas on the current Node runtime, ingest without async retries", () => {
  t.resourcePropertiesCountIs("AWS::Lambda::Function", { Runtime: "nodejs26.x", Architectures: ["arm64"] }, 2);
  t.hasResourceProperties("AWS::Lambda::EventInvokeConfig", { MaximumRetryAttempts: 0 });
  t.hasResourceProperties("AWS::Events::Rule", {
    ScheduleExpression: "rate(6 hours)",
    Targets: [Match.objectLike({ RetryPolicy: { MaximumRetryAttempts: 0 } })],
  });
});

test("data stores: private encrypted bucket, on-demand table with PITR, both retained", () => {
  t.hasResourceProperties("AWS::S3::Bucket", {
    PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true },
    VersioningConfiguration: { Status: "Enabled" },
  });
  t.hasResourceProperties("AWS::DynamoDB::Table", {
    BillingMode: "PAY_PER_REQUEST", PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
  });
  t.hasResource("AWS::DynamoDB::Table", { DeletionPolicy: "Retain" });
  t.hasResource("AWS::S3::Bucket", { DeletionPolicy: "Retain" });
});

test("API is throttled, access-logged and CORS-limited to the site", () => {
  t.hasResourceProperties("AWS::ApiGatewayV2::Stage", {
    DefaultRouteSettings: { ThrottlingRateLimit: 2, ThrottlingBurstLimit: 5 },
    AccessLogSettings: Match.objectLike({ DestinationArn: Match.anyValue() }),
  });
  t.hasResourceProperties("AWS::ApiGatewayV2::Api", {
    CorsConfiguration: Match.objectLike({ AllowOrigins: ["https://tarangj.com"], AllowMethods: ["GET"] }),
  });
});

test("staleness alarm pages on silence; budget only exists with an alert email", () => {
  for (const c of ["leo", "starlink"]) {
    t.hasResourceProperties("AWS::CloudWatch::Alarm", {
      MetricName: "SnapshotsWritten", Dimensions: [{ Name: "Constellation", Value: c }],
      ComparisonOperator: "LessThanThreshold", TreatMissingData: "breaching",
      Period: 3600, EvaluationPeriods: 13, DatapointsToAlarm: 13,
    });
  }
  t.resourceCountIs("AWS::CloudWatch::Alarm", 4);
  t.resourceCountIs("AWS::Budgets::Budget", 0);
  t.resourceCountIs("AWS::SNS::Subscription", 0);
  const withEmail = synth("alerts@example.com");
  withEmail.resourceCountIs("AWS::Budgets::Budget", 1);
  withEmail.hasResourceProperties("AWS::SNS::Subscription", { Protocol: "email", Endpoint: "alerts@example.com" });
});

test("GitHub deploy role trusts only aws-prod of the named repo, in both subject formats", () => {
  const g = Template.fromStack(new GithubDeployStack(new App(), "G", {
    env, githubRepo: "tarang-tj/overhead", immutableSubjectPrefix: "repo:tarang-tj@234515000/overhead@1450046348",
  }));
  g.hasResourceProperties("AWS::IAM::Role", {
    AssumeRolePolicyDocument: Match.objectLike({
      Statement: [Match.objectLike({
        Condition: {
          StringEquals: { "token.actions.githubusercontent.com:aud": "sts.amazonaws.com", "token.actions.githubusercontent.com:sub": [
            "repo:tarang-tj/overhead:environment:aws-prod",
            "repo:tarang-tj@234515000/overhead@1450046348:environment:aws-prod",
          ] },
        },
      })],
    }),
  });
});

test("force payload accepts only known constellations", () => {
  assert.deepEqual(parseForce({ force: ["leo", "oneweb", 3] }), ["leo"]);
  assert.deepEqual(parseForce(undefined), []);
  assert.deepEqual(parseForce({ force: "leo" }), []);
});

test("EMF record declares the metrics the alarm and dashboard read", () => {
  const rec = emfRecord({
    key: "leo", events: 3, baseline: false,
    snapshot: { inOrbit: 391, raising: 40, onStation: 350, descending: 1 } as never,
  }, 0);
  assert.equal(rec.SnapshotsWritten, 1);
  assert.equal(rec.Constellation, "leo");
  const names = rec._aws.CloudWatchMetrics.flatMap((m) => m.Metrics.map((x) => x.Name));
  assert.deepEqual(names, ["SnapshotsWritten", "InOrbit", "Raising", "OnStation", "Descending", "LineEvents"]);
});
