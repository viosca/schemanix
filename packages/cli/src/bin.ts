#!/usr/bin/env node
import { runCliArgs } from "./index.js";

const result = runCliArgs(process.argv.slice(2));
if (result.output) {
  if (result.exitCode === 0) {
    console.log(result.output);
  } else {
    console.error(result.output);
  }
}
process.exitCode = result.exitCode;
