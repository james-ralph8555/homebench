import { CfnOutput, Duration, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib'
import * as acm from 'aws-cdk-lib/aws-certificatemanager'
import { OidcProviderNative, PolicyStatement, Role, WebIdentityPrincipal } from 'aws-cdk-lib/aws-iam'
import {
  AllowedMethods,
  BehaviorOptions,
  CachePolicy,
  CachedMethods,
  Distribution,
  ErrorResponse,
  OriginRequestCookieBehavior,
  OriginRequestHeaderBehavior,
  OriginRequestPolicy,
  OriginRequestQueryStringBehavior,
  ResponseHeadersPolicy,
  ViewerProtocolPolicy,
} from 'aws-cdk-lib/aws-cloudfront'
import { S3BucketOrigin } from 'aws-cdk-lib/aws-cloudfront-origins'
import { OriginAccessIdentity } from 'aws-cdk-lib/aws-cloudfront'
import {
  BlockPublicAccess,
  Bucket,
  BucketEncryption,
  HttpMethods,
} from 'aws-cdk-lib/aws-s3'
import { Construct } from 'constructs'

export interface HomebenchSiteStackProps extends StackProps {
  domainName?: string
  certificateArn?: string
}

/** Where the site is. Its files come from the workflow deploy.yml, which runs scripts/deploy-site.sh. */
export class HomebenchSiteStack extends Stack {
  constructor(scope: Construct, id: string, props: HomebenchSiteStackProps = {}) {
    super(scope, id, props)

    const { domainName, certificateArn } = props
    if (!domainName || !certificateArn) {
      throw new Error(
        'domainName and certificateArn are required (set in infra/cdk.json context or pass -c). Deploying without them strips the custom domain from CloudFront.',
      )
    }

    const siteBucket = new Bucket(this, 'SiteBucket', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      removalPolicy: RemovalPolicy.RETAIN,
      autoDeleteObjects: false,
      cors: [
        {
          allowedMethods: [HttpMethods.GET, HttpMethods.HEAD],
          allowedOrigins: ['*'],
          allowedHeaders: ['*'],
        },
      ],
    })

    const originAccessIdentity = new OriginAccessIdentity(this, 'OriginAccessIdentity', {
      comment: 'Access identity for the Homebench static site bucket',
    })

    const crossOriginIsolationHeaders = [
      {
        header: 'Cross-Origin-Opener-Policy',
        value: 'same-origin',
        override: true,
      },
      {
        header: 'Cross-Origin-Embedder-Policy',
        value: 'require-corp',
        override: true,
      },
    ]

    const responseHeadersPolicy = new ResponseHeadersPolicy(this, 'ResponseHeadersPolicy', {
      customHeadersBehavior: {
        customHeaders: crossOriginIsolationHeaders,
      },
    })

    const originPolicy = new OriginRequestPolicy(this, 'OriginRequestPolicy', {
      cookieBehavior: OriginRequestCookieBehavior.none(),
      headerBehavior: OriginRequestHeaderBehavior.none(),
      queryStringBehavior: OriginRequestQueryStringBehavior.none(),
    })

    const defaultBehavior: BehaviorOptions = {
      origin: S3BucketOrigin.withOriginAccessIdentity(siteBucket, {
        originAccessIdentity,
      }),
      viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      allowedMethods: AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
      cachedMethods: CachedMethods.CACHE_GET_HEAD_OPTIONS,
      cachePolicy: CachePolicy.CACHING_OPTIMIZED,
      originRequestPolicy: originPolicy,
      responseHeadersPolicy,
      compress: true,
    }

    const errorResponses: ErrorResponse[] = [
      {
        httpStatus: 403,
        responseHttpStatus: 200,
        responsePagePath: '/index.html',
        ttl: Duration.minutes(5),
      },
      {
        httpStatus: 404,
        responseHttpStatus: 200,
        responsePagePath: '/index.html',
        ttl: Duration.minutes(5),
      },
    ]

    const distribution = new Distribution(this, 'SiteDistribution', {
      defaultBehavior,
      defaultRootObject: 'index.html',
      comment: 'Homebench static site distribution',
      errorResponses,
      certificate: acm.Certificate.fromCertificateArn(
        this,
        'DistributionCertificate',
        certificateArn,
      ),
      domainNames: [domainName],
    })

    // Lets the workflow deploy.yml upload the site, and nothing else. It cannot delete files.
    const github = new OidcProviderNative(this, 'GitHubProvider', {
      url: 'https://token.actions.githubusercontent.com',
      clientIds: ['sts.amazonaws.com'],
    })
    const deployRole = new Role(this, 'GitHubDeployRole', {
      roleName: 'homebench-github-deploy',
      description: 'Uploads homebench from GitHub Actions, only from the main branch',
      assumedBy: new WebIdentityPrincipal(github.oidcProviderArn, {
        StringEquals: {
          'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
          'token.actions.githubusercontent.com:sub': 'repo:james-ralph8555/homebench:ref:refs/heads/main',
        },
      }),
      maxSessionDuration: Duration.hours(1),
    })
    deployRole.addToPolicy(new PolicyStatement({ actions: ['s3:ListBucket'], resources: [siteBucket.bucketArn] }))
    deployRole.addToPolicy(new PolicyStatement({ actions: ['s3:PutObject'], resources: [siteBucket.arnForObjects('*')] }))
    deployRole.addToPolicy(new PolicyStatement({
      actions: ['cloudfront:CreateInvalidation', 'cloudfront:GetInvalidation'],
      resources: [distribution.distributionArn],
    }))

    new CfnOutput(this, 'DeployRoleArn', {
      value: deployRole.roleArn,
    })

    new CfnOutput(this, 'BucketName', {
      value: siteBucket.bucketName,
    })

    new CfnOutput(this, 'CloudFrontDistributionId', {
      value: distribution.distributionId,
    })

    new CfnOutput(this, 'CloudFrontDomainName', {
      value: distribution.domainName,
    })
  }
}
