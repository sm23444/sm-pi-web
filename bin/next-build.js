/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require("node:fs");
const path = require("node:path");

const snapshotRoot = process.env.USERPROFILE
  ? `${path.resolve(process.env.USERPROFILE, ".agent-desktop", "snapshots").toLowerCase()}${path.sep}`
  : null;
const readlink = fs.readlink;

if (snapshotRoot) {
  fs.readlink = function (target, callback) {
    return readlink.call(this, target, (error, link) => {
      if (
        error?.code !== "EPERM"
        || !path.resolve(target).toLowerCase().startsWith(snapshotRoot)
      ) {
        return callback(error, link);
      }

      fs.lstat(target, (statError, stats) => {
        if (statError || stats.isSymbolicLink()) return callback(error);
        const notALink = Object.assign(new Error("Path is not a symbolic link"), { code: "EINVAL" });
        callback(notALink);
      });
    });
  };
}

const nextCli = require.resolve("next/dist/bin/next");
process.argv = [process.argv[0], nextCli, "build", "--webpack", ...process.argv.slice(2)];
require(nextCli);
