import {
  UploadPartCommand,
  S3Client,
  ListPartsCommand,
  ListMultipartUploadsCommand,
  CreateMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CompleteMultipartUploadCommandOutput,
  AbortMultipartUploadCommand,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Request, Response } from 'express';
import crypto from 'crypto';
import path from 'path';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import {
  directName,
  directSize,
  partLength,
} from '@gitroom/nestjs-libraries/postonce/storage/direct-upload';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { fileTypeFromBuffer } = require('file-type');

const ALLOWED_EXT_TO_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.mp4': 'video/mp4',
};

// Multipart uploads go through the normalizer, so they may also carry
// QuickTime, which it turns into an mp4; simple uploads never do
function multipartExtToMime(): Record<string, string> {
  return {
    ...ALLOWED_EXT_TO_MIME,
    ...(UploadFactory.processorEnabled() ? { '.mov': 'video/quicktime' } : {}),
  };
}

function normalizeExtension(filename: string): string | null {
  const ext = path.extname(filename || '').toLowerCase();
  return multipartExtToMime()[ext] ? ext : null;
}

const { CLOUDFLARE_BUCKET_URL } = process.env;
const bucket = UploadFactory.bucket();
const CLOUDFLARE_BUCKETNAME = bucket.name;

const R2 = new S3Client({
  region: 'auto',
  endpoint: bucket.endpoint,
  credentials: {
    accessKeyId: bucket.accessKey,
    secretAccessKey: bucket.secretKey,
  },
  requestChecksumCalculation: 'WHEN_REQUIRED',
});

// PostOnce (D-232): a bucket that never answers does not hold the next step
const ANSWER_WITHIN_MS = 60_000;
// S3 may need several minutes to join the parts of a long video
// https://docs.aws.amazon.com/AmazonS3/latest/API/API_CompleteMultipartUpload.html (2027-01-02)
const JOINED_WITHIN_MS = 10 * 60_000;
const ask = ((command: never) =>
  R2.send(command, {
    abortSignal: AbortSignal.timeout(
      (command as object) instanceof CompleteMultipartUploadCommand
        ? JOINED_WITHIN_MS
        : ANSWER_WITHIN_MS
    ),
  })) as unknown as S3Client['send'];

// PostOnce (D-217): the error of the storage names the bucket and its server
const STORAGE_FAILED = {
  message: 'The storage did not take the file. Please try again.',
};

// PostOnce (D-230): the announced length of the file, when this workspace began it
const sizeOf = (req: Request, key: unknown) =>
  // @ts-ignore
  directSize(req.org?.id || '', key);

// PostOnce (D-230): the uploads that were begun and not finished
export async function openUploads() {
  const open: { key: string; uploadId: string; startedAt?: Date }[] = [];
  let at: { KeyMarker?: string; UploadIdMarker?: string } = {};
  for (;;) {
    const page = await ask(
      new ListMultipartUploadsCommand({ Bucket: CLOUDFLARE_BUCKETNAME, ...at })
    );
    for (const upload of page.Uploads || []) {
      open.push({
        key: upload.Key!,
        uploadId: upload.UploadId!,
        startedAt: upload.Initiated,
      });
    }
    if (!page.IsTruncated || !page.NextKeyMarker) {
      return open;
    }
    at = {
      KeyMarker: page.NextKeyMarker,
      UploadIdMarker: page.NextUploadIdMarker,
    };
  }
}

export async function abortUpload(key: string, uploadId: string) {
  await ask(
    new AbortMultipartUploadCommand({
      Bucket: CLOUDFLARE_BUCKETNAME,
      Key: key,
      UploadId: uploadId,
    })
  );
}

// PostOnce (D-232): the addresses of the files that came into the bucket in this time
export async function filesSince(from: Date, until: Date) {
  const found: string[] = [];
  let at: string | undefined;
  do {
    const page = await ask(
      new ListObjectsV2Command({
        Bucket: CLOUDFLARE_BUCKETNAME,
        ContinuationToken: at,
      })
    );
    for (const file of page.Contents || []) {
      if (file.LastModified! >= from && file.LastModified! < until) {
        found.push(CLOUDFLARE_BUCKET_URL + '/' + file.Key);
      }
    }
    at = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (at);
  return found;
}

// Function to generate a random string
function generateRandomString() {
  return makeId(20);
}

export default async function handleR2Upload(
  endpoint: string,
  req: Request,
  res: Response
) {
  // PostOnce (D-230): every step after the first is for a file this workspace began
  const key =
    endpoint === 'prepare-upload-parts'
      ? req.body?.partData?.key
      : req.body?.key;
  if (endpoint !== 'create-multipart-upload' && sizeOf(req, key) === null) {
    return res
      .status(403)
      .json({ message: 'This upload was not started in this workspace.' });
  }
  switch (endpoint) {
    case 'create-multipart-upload':
      return createMultipartUpload(req, res);
    case 'prepare-upload-parts':
      return prepareUploadParts(req, res);
    case 'complete-multipart-upload':
      return completeMultipartUpload(req, res);
    case 'list-parts':
      return listParts(req, res);
    case 'abort-multipart-upload':
      return abortMultipartUpload(req, res);
    case 'sign-part':
      return signPart(req, res);
  }
  return res.status(404).end();
}

export async function simpleUpload(
  data: Buffer,
  originalFilename: string,
  _contentType: string
) {
  const detected = await fileTypeFromBuffer(data);
  if (!detected || !Object.values(ALLOWED_EXT_TO_MIME).includes(detected.mime)) {
    throw new Error('Unsupported file type.');
  }
  const fileExtension = `.${detected.ext}`;
  const safeContentType = detected.mime;
  const randomFilename = generateRandomString() + fileExtension;

  const params = {
    Bucket: CLOUDFLARE_BUCKETNAME,
    Key: randomFilename,
    Body: data,
    ContentType: safeContentType,
  };

  const command = new PutObjectCommand({ ...params });
  await R2.send(command);

  return CLOUDFLARE_BUCKET_URL + '/' + randomFilename;
}

export async function createMultipartUpload(req: Request, res: Response) {
  const { file, fileHash } = req.body;
  const safeExt = normalizeExtension(file?.name || '');
  if (!safeExt) {
    return res.status(400).json({ message: 'Unsupported file type.' });
  }
  const size = Number(req.body.size);
  if (!Number.isSafeInteger(size) || size < 1) {
    return res.status(400).json({
      message: 'The file is empty, or this page is old. Reload the page and try again.',
    });
  }
  const safeContentType = multipartExtToMime()[safeExt];
  // @ts-ignore
  const randomFilename = directName(req.org.id, size) + safeExt;

  try {
    const params = {
      Bucket: CLOUDFLARE_BUCKETNAME,
      Key: `${randomFilename}`,
      ContentType: safeContentType,
      Metadata: {
        'x-amz-meta-file-hash': fileHash,
      },
    };

    const command = new CreateMultipartUploadCommand({ ...params });
    const response = await ask(command);
    return res.status(200).json({
      uploadId: response.UploadId,
      key: response.Key,
    });
  } catch (err) {
    console.log('Error', err);
    return res.status(500).json({ source: { status: 500 } });
  }
}

export async function prepareUploadParts(req: Request, res: Response) {
  const { partData } = req.body;

  const parts = partData.parts;

  const response = {
    presignedUrls: {},
  };

  for (const part of parts) {
    const length = partLength(sizeOf(req, partData.key)!, Number(part.number));
    if (!length) {
      return res.status(400).json({ message: 'The file has no such part.' });
    }
    try {
      const params = {
        Bucket: CLOUDFLARE_BUCKETNAME,
        Key: partData.key,
        PartNumber: part.number,
        UploadId: partData.uploadId,
        ContentLength: length,
      };
      const command = new UploadPartCommand({ ...params });
      const url = await getSignedUrl(R2, command, { expiresIn: 3600 });

      // @ts-ignore
      response.presignedUrls[part.number] = url;
    } catch (err) {
      console.log('Error', err);
      return res.status(500).json(STORAGE_FAILED);
    }
  }

  return res.status(200).json(response);
}

export async function listParts(req: Request, res: Response) {
  const { key, uploadId } = req.body;

  try {
    const params = {
      Bucket: CLOUDFLARE_BUCKETNAME,
      Key: key,
      UploadId: uploadId,
    };
    const command = new ListPartsCommand({ ...params });
    const response = await ask(command);

    return res.status(200).json(response['Parts']);
  } catch (err) {
    console.log('Error', err);
    return res.status(500).json(STORAGE_FAILED);
  }
}

export async function completeMultipartUpload(req: Request, res: Response) {
  const { key, uploadId, parts } = req.body;

  try {
    const command = new CompleteMultipartUploadCommand({
      Bucket: CLOUDFLARE_BUCKETNAME,
      Key: key,
      UploadId: uploadId,
      MultipartUpload: { Parts: parts },
    });
    // PostOnce (D-232): without an answer the file may be there all the same,
    // and the check of its length below says whether it is whole
    let unanswered: unknown;
    const response = await ask(command).catch((err) => {
      unanswered = err;
      return {} as CompleteMultipartUploadCommandOutput;
    });

    const safeExt = normalizeExtension(key || '');
    if (!safeExt) {
      await ask(
        new DeleteObjectCommand({ Bucket: CLOUDFLARE_BUCKETNAME, Key: key })
      );
      return res.status(400).json({ message: 'Unsupported file type.' });
    }
    const expectedMime = multipartExtToMime()[safeExt];

    const head = await ask(
      new GetObjectCommand({
        Bucket: CLOUDFLARE_BUCKETNAME,
        Key: key,
        Range: 'bytes=0-4100',
      })
    ).catch((err) => {
      throw unanswered || err;
    });
    // PostOnce (D-230): what arrived is what was announced
    const size = Number(head.ContentRange?.split('/').pop());
    if (size !== sizeOf(req, key)) {
      // @ts-ignore
      head.Body?.destroy?.();
      await ask(
        new DeleteObjectCommand({ Bucket: CLOUDFLARE_BUCKETNAME, Key: key })
      );
      return res
        .status(400)
        .json({ message: 'The file did not arrive whole. Please try again.' });
    }
    const chunks: Buffer[] = [];
    const slow = setTimeout(
      // @ts-ignore
      () => head.Body?.destroy?.(new Error('The bucket stopped answering')),
      ANSWER_WITHIN_MS
    );
    try {
      // @ts-ignore
      for await (const chunk of head.Body as AsyncIterable<Buffer>) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
    } finally {
      clearTimeout(slow);
    }
    const prefix = Buffer.concat(chunks);
    const detected = await fileTypeFromBuffer(prefix);

    // .mov and .mp4 are the same ISO BMFF family: a .mov with an ISO brand
    // sniffs as video/mp4 and a QuickTime-brand file is often named .mp4.
    // The normalizer reads both and always writes an mp4, so accept both
    // for either extension whenever it is on; without it .mp4 stays strict.
    const acceptedMimes =
      UploadFactory.processorEnabled() &&
      (safeExt === '.mov' || safeExt === '.mp4')
        ? ['video/quicktime', 'video/mp4']
        : [expectedMime];
    if (!detected || !acceptedMimes.includes(detected.mime)) {
      await ask(
        new DeleteObjectCommand({ Bucket: CLOUDFLARE_BUCKETNAME, Key: key })
      );
      return res
        .status(400)
        .json({ message: 'File contents do not match declared type.' });
    }

    // PostOnce (D-215): the name we sent, because not every bucket gives it back
    response.Location =
      process.env.CLOUDFLARE_BUCKET_URL + '/' + key.split('/').at(-1);
    return { ...response, size };
  } catch (err) {
    console.log('Error', err);
    // PostOnce (D-232): the controller removes what may have arrived
    return res.status(500).json(STORAGE_FAILED);
  }
}

export async function abortMultipartUpload(req: Request, res: Response) {
  const { key, uploadId } = req.body;

  try {
    const params = {
      Bucket: CLOUDFLARE_BUCKETNAME,
      Key: key,
      UploadId: uploadId,
    };
    const command = new AbortMultipartUploadCommand({ ...params });
    const response = await ask(command);

    return res.status(200).json(response);
  } catch (err) {
    console.log('Error', err);
    return res.status(500).json(STORAGE_FAILED);
  }
}

export async function signPart(req: Request, res: Response) {
  const { key, uploadId } = req.body;
  const partNumber = parseInt(req.body.partNumber);
  // PostOnce (D-230): the address takes a part of exactly this length
  const length = partLength(sizeOf(req, key)!, partNumber);
  if (!length) {
    return res.status(400).json({ message: 'The file has no such part.' });
  }

  const params = {
    Bucket: CLOUDFLARE_BUCKETNAME,
    Key: key,
    PartNumber: partNumber,
    UploadId: uploadId,
    ContentLength: length,
    Expires: 3600,
  };

  const command = new UploadPartCommand({ ...params });
  const url = await getSignedUrl(R2, command, { expiresIn: 3600 });

  return res.status(200).json({
    url: url,
  });
}
