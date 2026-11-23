/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require("node:fs");
const path = require("node:path");

const snapshotRoot = process.env.USERPROFILE
  ? `${path.resolve(process.env.USERPROFILE, ".agent-desktop", "snapshots").toLowerCase()}${path.sep}`
  : null;
const readlink = fs.readlink;

if (snapshotRoot) {
  const isSnapshotPath = (target) =>
    path.resolve(target).toLowerCase().startsWith(snapshotRoot);
  const notALinkError = () =>
    Object.assign(new Error("Path is not a symbolic link"), { code: "EINVAL" });

  fs.readlink = function (target, callback) {
    return readlink.call(this, target, (error, link) => {
      if (error?.code !== "EPERM" || !isSnapshotPath(target)) {
        return callback(error, link);
      }

      fs.lstat(target, (statError, stats) => {
        if (statError || stats.isSymbolicLink()) return callback(error);
        callback(notALinkError());
      });
    });
  };

  const readlinkSync = fs.readlinkSync;
  fs.readlinkSync = function (target, options) {
    try {
      return readlinkSync.call(this, target, options);
    } catch (error) {
      if (error?.code !== "EPERM" || !isSnapshotPath(target)) throw error;
      const stats = fs.lstatSync(target);
      if (stats.isSymbolicLink()) throw error;
      throw notALinkError();
    }
  };

  const readlinkPromise = fs.promises.readlink;
  fs.promises.readlink = async function (target, options) {
    try {
      return await readlinkPromise.call(this, target, options);
    } catch (error) {
      if (error?.code !== "EPERM" || !isSnapshotPath(target)) throw error;
      const stats = await fs.promises.lstat(target);
      if (stats.isSymbolicLink()) throw error;
      throw notALinkError();
    }
  };
}

const nextCli = require.resolve("next/dist/bin/next");
process.argv = [process.argv[0], nextCli, "build", "--webpack", ...process.argv.slice(2)];
require(nextCli);
