// Keyless CI deploys: the aws-prod GitHub environment assumes this role through OIDC. The role can
// only assume the CDK bootstrap roles, so what it may change is bounded by `cdk bootstrap`,
// and no long-lived access key exists anywhere.
import { CfnOutput, Duration, Stack, Validations, type StackProps } from "aws-cdk-lib";
import { OidcProviderNative, PolicyStatement, Role, WebIdentityPrincipal } from "aws-cdk-lib/aws-iam";
import type { Construct } from "constructs";

export interface GithubDeployStackProps extends StackProps {
  /** owner/repo allowed to deploy. */
  githubRepo: string;
  /**
   * Immutable subject prefix, e.g. "repo:owner@123/repo@456". Repos with GitHub's immutable OIDC
   * subjects (GET /repos/{repo}/actions/oidc/customization/sub) send this instead of "repo:owner/repo".
   */
  immutableSubjectPrefix?: string;
  /** ARN of an existing GitHub OIDC provider (an account holds only one per URL). */
  existingProviderArn?: string;
}

const GITHUB_OIDC = "token.actions.githubusercontent.com";
export const DEPLOY_ENVIRONMENT = "aws-prod";

export class GithubDeployStack extends Stack {
  constructor(scope: Construct, id: string, props: GithubDeployStackProps) {
    super(scope, id, props);
    const providerArn = props.existingProviderArn ?? new OidcProviderNative(this, "GithubOidc", {
      url: `https://${GITHUB_OIDC}`,
      clientIds: ["sts.amazonaws.com"],
    }).oidcProviderArn;

    const role = new Role(this, "DeployRole", {
      description: `GitHub Actions deploy for ${props.githubRepo} (environment ${DEPLOY_ENVIRONMENT})`,
      maxSessionDuration: Duration.hours(1),
      assumedBy: new WebIdentityPrincipal(providerArn, {
        // Environment-scoped, not ref-scoped: any workflow on main (pages.yml also has id-token)
        // would match a ref subject. The aws-prod environment is protected to main in repo settings.
        StringEquals: {
          [`${GITHUB_OIDC}:aud`]: "sts.amazonaws.com",
          // Both subject forms, so switching the repo's OIDC subject setting cannot break deploys.
          [`${GITHUB_OIDC}:sub`]: [`repo:${props.githubRepo}`, props.immutableSubjectPrefix]
            .filter(Boolean).map((prefix) => `${prefix}:environment:${DEPLOY_ENVIRONMENT}`),
        },
      }),
    });
    role.addToPolicy(new PolicyStatement({
      actions: ["sts:AssumeRole"],
      resources: [`arn:${this.partition}:iam::${this.account}:role/cdk-hnb659fds-*-${this.account}-${this.region}`],
    }));

    Validations.of(role).acknowledge({
      id: "AwsSolutions-IAM5",
      reason: "Scoped to this account's CDK bootstrap roles (deploy, file/image publishing, lookup); the * is the role kind, which CDK names.",
    });

    new CfnOutput(this, "DeployRoleArn", { value: role.roleArn });
  }
}
