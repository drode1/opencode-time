import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const release = process.argv.includes("--release");
const targetIndex = process.argv.indexOf("--target");
const target = targetIndex === -1 ? undefined : process.argv[targetIndex + 1];
if (targetIndex !== -1 && (!target || target.startsWith("--")))
	throw new Error("--target requires a Rust target triple");
const targets = {
	"x86_64-unknown-linux-gnu": {
		platform: "linux-x64",
		binary: "opencode-time-sidecar",
	},
};
const targetEntry = target ? targets[target] : undefined;
if (target && !targetEntry)
	throw new Error(`Unsupported sidecar target: ${target}`);
const profile = release ? "release" : "debug";
const args = [
	"build",
	...(release ? ["--release"] : []),
	...(target ? ["--target", target] : []),
	"--locked",
	"--manifest-path",
	join(root, "rust", "time-core", "Cargo.toml"),
	"--bin",
	"opencode-time-sidecar",
];
execFileSync("cargo", args, { cwd: root, stdio: "inherit" });

const platform = targetEntry?.platform ?? `${process.platform}-${process.arch}`;
const executable =
	targetEntry?.binary ??
	(process.platform === "win32"
		? "opencode-time-sidecar.exe"
		: "opencode-time-sidecar");
const source = join(
	root,
	"rust",
	"time-core",
	"target",
	...(target ? [target] : []),
	profile,
	executable,
);
const destinationDirectory = join(root, "dist", "sidecar", platform);
const destination = join(destinationDirectory, executable);
mkdirSync(destinationDirectory, { recursive: true });
copyFileSync(source, destination);
if (!platform.startsWith("win32-")) chmodSync(destination, 0o755);
console.log(`Packaged ${destination}`);
