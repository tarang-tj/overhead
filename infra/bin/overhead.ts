// CDK app. Context (cdk.json or -c): region, githubRepo, allowedOrigins,
// alertEmail (optional, enables SNS email + the $5 budget), githubOidcProviderArn (optional).
import { App, Validations } from "aws-cdk-lib";
import { AwsSolutionsChecks } from "cdk-nag";
import { GithubDeployStack } from "../lib/github-deploy-stack.ts";
import { suppressOverhead } from "../lib/nag-suppressions.ts";
import { OverheadStack } from "../lib/overhead-stack.ts";

const app = new App();
const ctx = (k: string) => app.node.tryGetContext(k);
const env = { account: process.env.CDK_DEFAULT_ACCOUNT, region: ctx("region") ?? process.env.CDK_DEFAULT_REGION };

const overhead = new OverheadStack(app, "OverheadStack", {
  env,
  description: "Overhead: 6-hourly Amazon Leo + Starlink line history (Lambda, EventBridge, S3, DynamoDB, HTTP API)",
  allowedOrigins: ctx("allowedOrigins"),
  alertEmail: ctx("alertEmail") || undefined,
});
suppressOverhead(overhead);

new GithubDeployStack(app, "OverheadGithubDeploy", {
  env,
  description: "GitHub Actions OIDC deploy role for Overhead",
  githubRepo: ctx("githubRepo"),
  immutableSubjectPrefix: ctx("githubImmutableSubjectPrefix") || undefined,
  existingProviderArn: ctx("githubOidcProviderArn") || undefined,
});

Validations.of(app).addPlugins(new AwsSolutionsChecks(app, { verbose: true }));
