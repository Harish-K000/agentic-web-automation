#!/usr/bin/env node
/**
 * Cross-platform post-build asset copy.
 * Replaces the Unix-only `rm -rf ... && cp -r ... && cp ...` in package.json.
 */
import { rmSync, cpSync, copyFileSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");

const src  = (p) => join(root, "src",  p);
const dist = (p) => join(root, "dist", p);

// 1. Remove stale templates dir
if (existsSync(dist("managed/templates"))) {
  rmSync(dist("managed/templates"), { recursive: true, force: true });
}

// 2. Copy templates
cpSync(src("managed/templates"), dist("managed/templates"), { recursive: true });

// 3. Copy domain-skills.json
copyFileSync(
  src("agent/domain-skills.json"),
  dist("agent/domain-skills.json")
);

console.log("copy-assets: done");
