// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * A tiny local npm registry: serves a packument plus tarball for one
 * package (the npm-bundle fixture, or the candidate akm-cli), the same shape
 * `tests/integration/registry/registry-network-boundary.test.ts` and
 * `tests/registry-resolve.test.ts` exercise against `AKM_NPM_REGISTRY`.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type CommandRunner, packPackage, runCommand } from "../../../scripts/package-install";

export interface FakeNpmRegistry {
  readonly url: string;
  readonly packageName: string;
  readonly packageVersion: string;
  readonly close: () => void;
}

interface ServedPackage {
  readonly name: string;
  readonly version: string;
  readonly tarball: string;
}

/**
 * Serve one package's packument (its version under the `latest` dist-tag) and tarball. With `upstream`, every other
 * request (the package's dependencies) is fetched from that registry, so `npm install <name>@latest` against this one
 * installs `tarball` as a published release would install.
 */
function servePackage(pkg: ServedPackage, upstream?: string): FakeNpmRegistry {
  const tarballBytes = fs.readFileSync(pkg.tarball);
  const shasum = createHash("sha1").update(tarballBytes).digest("hex");
  // npm links bins and installs dependencies from the registry's manifest, not the tarball's: publish it whole.
  const manifest = JSON.parse(
    execFileSync("tar", ["-xzOf", pkg.tarball, "package/package.json"], { encoding: "utf8" }),
  ) as Record<string, unknown>;
  const tarballName = `${pkg.name}-${pkg.version}.tgz`;

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === `/${pkg.name}`) {
        const tarballUrl = `${url.origin}/${pkg.name}/-/${tarballName}`;
        const packument: Record<string, unknown> = {
          name: pkg.name,
          "dist-tags": { latest: pkg.version },
          versions: {
            [pkg.version]: { ...manifest, name: pkg.name, version: pkg.version, dist: { tarball: tarballUrl, shasum } },
          },
        };
        return new Response(JSON.stringify(packument), { headers: { "Content-Type": "application/json" } });
      }
      if (url.pathname === `/${pkg.name}/-/${tarballName}`) {
        return new Response(tarballBytes, { headers: { "Content-Type": "application/octet-stream" } });
      }
      if (!upstream) return new Response("not found", { status: 404 });
      const accept = request.headers.get("accept");
      const response = await fetch(`${upstream}${url.pathname}${url.search}`, accept ? { headers: { accept } } : {});
      // The body is already decoded: pass on its type, never the upstream's encoding or length.
      return new Response(await response.arrayBuffer(), {
        status: response.status,
        headers: { "Content-Type": response.headers.get("content-type") ?? "application/octet-stream" },
      });
    },
  });

  return {
    url: `http://127.0.0.1:${server.port}`,
    packageName: pkg.name,
    packageVersion: pkg.version,
    close: () => server.stop(true),
  };
}

/** A registry that publishes the candidate tarball as `name@version`, the `latest` release, and forwards the rest to npm. */
export function serveCandidateRegistry(name: string, version: string, tarball: string): FakeNpmRegistry {
  return servePackage({ name, version, tarball }, "https://registry.npmjs.org");
}

export async function serveFakeNpmRegistry(
  workDir: string,
  packageName = "akm-upgrade-rehearsal-fixture",
  packageVersion = "1.0.0",
  runner: CommandRunner = runCommand,
): Promise<FakeNpmRegistry> {
  const sourceDir = path.join(workDir, "npm-pkg-source");
  fs.mkdirSync(path.join(sourceDir, "skills", "npm-fixture-skill"), { recursive: true });
  fs.writeFileSync(
    path.join(sourceDir, "package.json"),
    `${JSON.stringify({ name: packageName, version: packageVersion, files: ["skills"] }, null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(sourceDir, "skills", "npm-fixture-skill", "SKILL.md"),
    "---\ndescription: Upgrade rehearsal npm bundle fixture skill\n---\n\n# npm fixture skill\n",
  );

  const tarball = await packPackage(sourceDir, path.join(workDir, "npm-pkg-packed"), runner);
  return servePackage({ name: packageName, version: packageVersion, tarball });
}
