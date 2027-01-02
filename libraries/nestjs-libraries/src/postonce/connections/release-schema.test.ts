import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '../../../../..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');

describe('D-159 the release step adds to the database and never removes', () => {
  const script = read('scripts/postonce-release-schema.sh');

  it('D-159: Fly runs the add-only step, not a bare schema push', () => {
    expect(read('fly.toml')).toContain(
      'release_command = "sh scripts/postonce-release-schema.sh"'
    );
  });

  it('D-159: it never passes the flag that accepts data loss', () => {
    expect(script).not.toContain('accept-data-loss');
  });

  it('D-159: it stops with a failure before a drop, rename or rewrite', () => {
    for (const word of ['DROP ', 'TRUNCATE', 'DELETE ', 'RENAME ', 'ALTER COLUMN']) {
      expect(script).toContain(word);
    }
    const refused = script.indexOf('REFUSED');
    const stop = script.indexOf('exit 1', refused);
    expect(refused).toBeGreaterThan(-1);
    expect(stop).toBeGreaterThan(refused);
    expect(stop).toBeLessThan(script.indexOf('db execute'));
  });

  it('D-159: the image holds the script, since the release step runs inside it', () => {
    expect(read('Dockerfile.fly')).toContain('COPY . /app');
  });
});

describe('D-212 a release that switches the bucket on needs all of its settings', () => {
  const bucket = {
    STORAGE_PROVIDER: 'cloudflare', CLOUDFLARE_ACCOUNT_ID: 'made-up', CLOUDFLARE_ACCESS_KEY: 'made-up', CLOUDFLARE_SECRET_ACCESS_KEY: 'made-up',
    CLOUDFLARE_BUCKETNAME: 'made-up', CLOUDFLARE_BUCKET_URL: 'https://media.example.test', CLOUDFLARE_REGION: 'auto',
  };
  const release = (env: Record<string, string>) => {
    const run = spawnSync('sh', ['scripts/postonce-release-schema.sh'], { cwd: root, encoding: 'utf8', timeout: 20000, env: { PATH: '/usr/bin:/bin', POSTONCE_OWNER_WORKSPACE_ID: 'made-up', ...env } });
    return { said: run.stdout.split('\n')[0], failed: run.stderr };
  };

  it('D-212 a missing one stops the release and is named, without a value', () => {
    expect(release({ ...bucket, CLOUDFLARE_ACCESS_KEY: '', CLOUDFLARE_REGION: '' }).said).toMatch(/^Release: REFUSED\. .* Missing: CLOUDFLARE_ACCESS_KEY CLOUDFLARE_REGION\. Set them/);
  });

  it('D-212 an address that would make broken links stops it too', () => {
    for (const url of ['https://media.example.test/', 'http://media.example.test', 'https://pub-1.r2.dev']) expect(release({ ...bucket, CLOUDFLARE_BUCKET_URL: url }).said, url).toMatch(/REFUSED\. CLOUDFLARE_BUCKET_URL must/);
  });

  it('D-215 with the storage address of Fly it asks for the settings Fly makes, and not for those of Cloudflare', () => {
    const fly = { STORAGE_PROVIDER: 'cloudflare', STORAGE_ENDPOINT: 'https://fly.storage.tigris.dev', AWS_ACCESS_KEY_ID: 'made-up', AWS_SECRET_ACCESS_KEY: 'made-up', BUCKET_NAME: 'made-up', CLOUDFLARE_BUCKET_URL: 'https://media.example.test' };
    expect(release(fly).said).toBe('');
    expect(release(fly).failed).toMatch(/DATABASE_URL/);
    expect(release({ ...fly, BUCKET_NAME: '', CLOUDFLARE_BUCKET_URL: '' }).said).toMatch(/Missing: BUCKET_NAME CLOUDFLARE_BUCKET_URL\. Set them/);
    expect(release({ ...bucket, CLOUDFLARE_BUCKET_URL: 'https://media.example.test', STORAGE_ENDPOINT: 'https://fly.storage.tigris.dev' }).said).toMatch(/Missing: AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY BUCKET_NAME\./);
  });

  it('D-215 the settings in fly.toml pass it with the secrets Fly makes', () => {
    const lines = [...read('fly.toml').matchAll(/^\s*(STORAGE_PROVIDER|STORAGE_ENDPOINT|CLOUDFLARE_BUCKET_URL) = "(.*)"$/gm)].map(([, name, value]) => [name, value]);
    expect(lines.map(([name]) => name)).toEqual(['STORAGE_PROVIDER', 'STORAGE_ENDPOINT', 'CLOUDFLARE_BUCKET_URL']);
    const run = release({ ...Object.fromEntries(lines), AWS_ACCESS_KEY_ID: 'made-up', AWS_SECRET_ACCESS_KEY: 'made-up', BUCKET_NAME: 'made-up' });
    expect(run.said).toBe('');
    expect(run.failed).toMatch(/DATABASE_URL/);
  });

  it('D-215 a storage company that the privacy page does not name stops it', () => {
    for (const address of ['https://s3.example.test', 'http://fly.storage.tigris.dev', 'https://fly.storage.tigris.dev/', 'https://t3.storage.dev.example.test']) {
      expect(release({ ...bucket, STORAGE_ENDPOINT: address }).said, address).toMatch(/REFUSED\. STORAGE_ENDPOINT/);
    }
  });

  it('D-215 while files stay on the disk, none of it is asked for', () => {
    expect(release({ STORAGE_PROVIDER: 'local', AWS_ACCESS_KEY_ID: 'made-up', BUCKET_NAME: 'made-up' }).said).toBe('');
  });

  it('D-212 with all of them it goes on to the database, which this run does not have', () => {
    const run = release(bucket);
    expect(run.said).toBe('');
    expect(run.failed).toMatch(/DATABASE_URL/);
  });
});

describe('D-199 the image installs the packages before the source arrives, from every file the install reads', () => {
  const docker = read('Dockerfile.fly');
  const install = docker.indexOf('RUN pnpm install');
  const source = docker.indexOf('COPY . /app');
  const before = docker.slice(0, install);

  it('D-199 install comes before the source, and the build after it', () => {
    expect(install).toBeGreaterThan(0);
    expect(install).toBeLessThan(source);
    expect(source).toBeLessThan(docker.indexOf('pnpm run build'));
    expect(docker.match(/COPY \. \/app/g)).toHaveLength(1);
  });

  it('D-199 the package lists and settings are there first', () => {
    expect(before).toContain('COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc /app/');
  });

  it('D-199 so is the package list of every workspace the repository holds', () => {
    const workspaces = read('pnpm-workspace.yaml').match(/- (\S+)\/\*/g)!.map((line: string) => line.slice(2, -2));
    const lists: string[] = [];
    for (const folder of workspaces) {
      for (const name of readdirSync(join(root, folder))) {
        if (existsSync(join(root, folder, name, 'package.json'))) lists.push(`${folder}/${name}/package.json`);
      }
    }
    expect(lists.length).toBeGreaterThan(3);
    for (const list of lists) expect(before, list).toContain(`COPY ${list} /app/${list}`);
  });

  it('D-199 and every file a postinstall step reads: the Prisma schema and each script a workspace runs', () => {
    const steps = ['preinstall', 'install', 'postinstall', 'prepare'];
    const rootScripts = JSON.parse(read('package.json')).scripts;
    // the root step generates the Prisma client from the schema
    expect(steps.filter((step) => rootScripts[step])).toEqual(['postinstall']);
    expect(rootScripts.postinstall).toBe('pnpm run prisma-generate');
    const schema = /--schema \.\/(\S+)/.exec(rootScripts['prisma-generate'])![1];
    expect(before).toContain(`COPY ${schema} /app/${schema}`);
    for (const app of readdirSync(join(root, 'apps'))) {
      const file = join(root, 'apps', app, 'package.json');
      if (!existsSync(file)) continue;
      const scripts = JSON.parse(readFileSync(file, 'utf8')).scripts || {};
      for (const step of steps.filter((name) => scripts[name])) {
        // each "node <file>" of the step must be in the image before the install
        const files = [...String(scripts[step]).matchAll(/node (\S+)/g)].map(([, path]) => path);
        expect(files.length, `${app} ${step}: ${scripts[step]}`).toBeGreaterThan(0);
        for (const path of files) {
          const folder = `apps/${app}/${path.split('/')[0]}`;
          expect(before, `${app} ${step} ${path}`).toContain(`COPY ${folder} /app/${folder}`);
        }
      }
    }
  });

  it('D-199 caches the running app never reads are removed in the step that makes them; what the release step reuses stays', () => {
    // a later step could only hide the files; they would stay in the layer below
    expect(docker).toMatch(/--global install pnpm@\S+ pm2 \\\n && rm -rf \/root\/\.npm\n/);
    expect(docker).toMatch(/RUN pnpm install \\\n && rm -rf \/root\/\.cache\/pnpm\/metadata\* \/root\/\.npm\n/);
    expect(docker).toMatch(/pnpm run build \\\n && rm -rf \/app\/apps\/frontend\/\.next\/cache\n/);
    // never the store the packages link into, nor what `pnpm dlx prisma` left for the release step
    expect(docker).not.toMatch(/rm -rf[^\n]*(\.local|pnpm\/dlx|\.cache\/prisma|\.cache\/pnpm(\s|$)|\/root\/\.cache(\s|$))/);
  });

  it('D-199 a value that changes per release is declared after the install, so it cannot rebuild it', () => {
    expect(docker.match(/ARG NEXT_PUBLIC_VERSION/g)).toHaveLength(1);
    expect(docker.indexOf('ARG NEXT_PUBLIC_VERSION')).toBeGreaterThan(install);
    expect(docker.indexOf('ARG NEXT_PUBLIC_VERSION')).toBeLessThan(docker.indexOf('pnpm run build'));
    expect(docker.indexOf('ENV NEXT_PUBLIC_VERSION=$NEXT_PUBLIC_VERSION')).toBeGreaterThan(docker.indexOf('ARG NEXT_PUBLIC_VERSION'));
  });
});
