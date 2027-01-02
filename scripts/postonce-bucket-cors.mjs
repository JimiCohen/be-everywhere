// PostOnce (D-215): tells the bucket that only our site may send files to it from a browser.
// Run it once on the web machine after `fly storage create`, which sets these secrets there.
// Says names only, never a value.
import { PutBucketCorsCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3';

const missing = ['AWS_ENDPOINT_URL_S3', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'BUCKET_NAME', 'FRONTEND_URL'].filter((name) => !process.env[name]);
if (missing.length) {
  console.log(`Nothing was changed. Missing: ${missing.join(' ')}.`);
  process.exit(1);
}

// reads the address and the key from the environment by itself
const client = new S3Client({ region: 'auto', maxAttempts: 1 });
try {
  await client.send(
    new PutBucketCorsCommand({
      Bucket: process.env.BUCKET_NAME,
      CORSConfiguration: {
        CORSRules: [{ AllowedOrigins: [process.env.FRONTEND_URL], AllowedMethods: ['GET', 'PUT'], AllowedHeaders: ['Content-Type'], ExposeHeaders: ['ETag'], MaxAgeSeconds: 3600 }],
      },
    })
  );
  console.log(`The bucket takes files from ${process.env.FRONTEND_URL} only.`);
} catch (err) {
  const status = err instanceof S3ServiceException ? err.$metadata?.httpStatusCode : undefined;
  console.log(`The bucket did not take the rule (${status ? `HTTP ${status}` : 'no answer'}). Nothing was changed.`);
  process.exitCode = 1;
}
