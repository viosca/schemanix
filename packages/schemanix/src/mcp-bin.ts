#!/usr/bin/env node
import { runMcpCli } from "@schemanix/mcp";

const result = await runMcpCli(process.argv.slice(2));
process.exitCode = result.exitCode;
