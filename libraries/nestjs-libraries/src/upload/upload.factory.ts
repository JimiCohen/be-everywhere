import { CloudflareStorage } from './cloudflare.storage';
import { IUploadProvider } from './upload.interface';
import { LocalStorage } from './local.storage';
import { IMediaProcessor } from './media.processor.interface';
import { RunPodMediaProcessor } from './runpod.media.processor';
import {
  ClipJob,
  ClipResult,
  IngestJob,
  IngestResult,
} from './clipping.processor.interface';
import { SlideshowJob, SlideshowResult } from './slideshow.processor.interface';

export class UploadFactory {
  // PostOnce (D-215): Cloudflare's bucket, or the one at STORAGE_ENDPOINT, which
  // speaks the same protocol. `fly storage create` sets its key and name itself,
  // under these names, so nobody has to copy them.
  static bucket() {
    if (process.env.STORAGE_ENDPOINT) {
      return {
        endpoint: process.env.STORAGE_ENDPOINT,
        accessKey: process.env.AWS_ACCESS_KEY_ID!,
        secretKey: process.env.AWS_SECRET_ACCESS_KEY!,
        region: 'auto',
        name: process.env.BUCKET_NAME!,
      };
    }
    return {
      endpoint: `https://${process.env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      accessKey: process.env.CLOUDFLARE_ACCESS_KEY!,
      secretKey: process.env.CLOUDFLARE_SECRET_ACCESS_KEY!,
      region: process.env.CLOUDFLARE_REGION!,
      name: process.env.CLOUDFLARE_BUCKETNAME!,
    };
  }

  static createStorage(): IUploadProvider {
    const storageProvider = process.env.STORAGE_PROVIDER || 'local';

    switch (storageProvider) {
      case 'local':
        return new LocalStorage(process.env.UPLOAD_DIRECTORY!);
      case 'cloudflare': {
        const bucket = UploadFactory.bucket();
        return new CloudflareStorage(
          bucket.endpoint,
          bucket.accessKey,
          bucket.secretKey,
          bucket.region,
          bucket.name,
          process.env.CLOUDFLARE_BUCKET_URL!
        );
      }
      default:
        throw new Error(`Invalid storage type ${storageProvider}`);
    }
  }

  // Normalization needs presigned URLs, so it is only available on cloud storage
  static processorEnabled() {
    return (
      process.env.STORAGE_PROVIDER === 'cloudflare' &&
      !!process.env.RUNPOD_API_KEY &&
      !!process.env.RUNPOD_ENDPOINT_ID
    );
  }

  static createProcessor(): IMediaProcessor | null {
    if (!UploadFactory.processorEnabled()) {
      return null;
    }

    return new RunPodMediaProcessor(
      process.env.RUNPOD_API_KEY!,
      process.env.RUNPOD_ENDPOINT_ID!
    );
  }

  // Slideshows (the Image Text Slides video generator) run on the normalization
  // endpoint, so they need exactly what normalization needs
  static createSlideshowProcessor(): IMediaProcessor<
    SlideshowJob,
    SlideshowResult
  > | null {
    if (!UploadFactory.processorEnabled()) {
      return null;
    }

    return new RunPodMediaProcessor<SlideshowJob, SlideshowResult>(
      process.env.RUNPOD_API_KEY!,
      process.env.RUNPOD_ENDPOINT_ID!
    );
  }

  // Clipping hands presigned URLs to the ingest and clip endpoints and to the
  // transcriber, so it is only available on cloud storage as well
  static clippingEnabled() {
    return (
      process.env.STORAGE_PROVIDER === 'cloudflare' &&
      !!process.env.RUNPOD_API_KEY &&
      !!process.env.RUNPOD_INGEST_ENDPOINT_ID &&
      !!process.env.RUNPOD_CLIPPER_ENDPOINT_ID &&
      !!process.env.DEEPGRAM_API_KEY &&
      // the clips are picked by the model
      !!process.env.OPENAI_API_KEY
    );
  }

  static createIngestProcessor(): IMediaProcessor<
    IngestJob,
    IngestResult
  > | null {
    if (!UploadFactory.clippingEnabled()) {
      return null;
    }

    return new RunPodMediaProcessor<IngestJob, IngestResult>(
      process.env.RUNPOD_API_KEY!,
      process.env.RUNPOD_INGEST_ENDPOINT_ID!
    );
  }

  static createClipProcessor(): IMediaProcessor<ClipJob, ClipResult> | null {
    if (!UploadFactory.clippingEnabled()) {
      return null;
    }

    return new RunPodMediaProcessor<ClipJob, ClipResult>(
      process.env.RUNPOD_API_KEY!,
      process.env.RUNPOD_CLIPPER_ENDPOINT_ID!
    );
  }
}
