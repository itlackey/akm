// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Loaded into the server with --require: writes one line to STARTED_PROGRAMS for every program the server starts.
const childProcess = require("node:child_process");
const fs = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");

const started = (file, args) =>
  fs.appendFileSync(process.env.STARTED_PROGRAMS, `${[file, ...(args ?? [])].join(" ")}\n`);

const { spawn } = childProcess.ChildProcess.prototype;
childProcess.ChildProcess.prototype.spawn = function (options) {
  started(options.file, options.args?.slice(1));
  return spawn.call(this, options);
};
for (const name of ["spawnSync", "execFileSync"]) {
  const run = childProcess[name];
  childProcess[name] = (file, ...rest) => {
    started(file, Array.isArray(rest[0]) ? rest[0] : []);
    return run(file, ...rest);
  };
}
syncBuiltinESMExports();
