import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

const source = readFileSync(
	new URL(
		"../../platforms/android/app/src/main/assets/init-void.sh",
		import.meta.url,
	),
	"utf8",
);

const functionsStart = source.indexOf("ensure_sandbox_tools() {");
const functionsEnd = source.indexOf("# If a command was supplied");
const functionsBlock = source.slice(functionsStart, functionsEnd);

const UTILS = ["cat", "chmod", "date", "rm"];

function stub(dir, name, body) {
	const path = join(dir, name);
	writeFileSync(path, `#!/bin/sh\n${body}\n`);
	chmodSync(path, 0o755);
}

function makeSandbox({ tools = [], manager = null, managerBody = "exit 0" } = {}) {
	const directory = mkdtempSync(join(tmpdir(), "acode-sandbox-tools-"));
	const bin = join(directory, "bin");
	const voidRoot = join(directory, "void");
	mkdirSync(bin, { recursive: true });
	mkdirSync(voidRoot, { recursive: true });
	for (const util of UTILS) {
		stub(bin, util, `exec /usr/bin/${util} "$@"`);
	}
	for (const tool of tools) {
		stub(bin, tool, "exit 0");
	}
	if (manager) {
		stub(bin, manager, `printf '%s\\n' "$@" >> "$STUB_LOG"\n${managerBody}`);
	}
	return { directory, bin, voidRoot, log: join(directory, "installer.log") };
}

function runEnsure(sandbox, extraEnv = {}) {
	const result = spawnSync(
		"/bin/sh",
		["-c", `${functionsBlock}\nensure_sandbox_tools`],
		{
			encoding: "utf8",
			timeout: 5000,
			env: {
				PATH: sandbox.bin,
				VOID_ROOT: sandbox.voidRoot,
				STUB_LOG: sandbox.log,
				STUB_BIN: sandbox.bin,
				...extraEnv,
			},
		},
	);
	if (result.error) throw result.error;
	return result;
}

function installerLog(log) {
	return existsSync(log) ? readFileSync(log, "utf8") : "";
}

function cleanup(sandbox) {
	rmSync(sandbox.directory, { recursive: true, force: true });
}

const fakeInstall = `case "$*" in *xz*) printf '#!/bin/sh\\nexit 0\\n' > "$STUB_BIN/xz" ;; esac\nchmod +x "$STUB_BIN/xz" 2>/dev/null || true`;

test("existing xz and tar skip provisioning", () => {
	const sandbox = makeSandbox({ tools: ["xz", "tar"], manager: "xbps-install" });
	try {
		expect(runEnsure(sandbox).status).toBe(0);
		expect(existsSync(join(sandbox.voidRoot, ".acode-tools-ready"))).toBe(true);
		expect(installerLog(sandbox.log)).toBe("");
	} finally {
		cleanup(sandbox);
	}
});

test("missing xz is installed through xbps and marked ready", () => {
	const sandbox = makeSandbox({
		tools: ["tar"],
		manager: "xbps-install",
		managerBody: fakeInstall,
	});
	try {
		expect(runEnsure(sandbox).status).toBe(0);
		expect(installerLog(sandbox.log)).toContain("-Sy xz");
		expect(existsSync(join(sandbox.voidRoot, ".acode-tools-ready"))).toBe(true);
	} finally {
		cleanup(sandbox);
	}
});

test("failed provisioning writes a cooldown marker", () => {
	const sandbox = makeSandbox({
		tools: ["tar"],
		manager: "xbps-install",
		managerBody: "exit 1",
	});
	try {
		expect(runEnsure(sandbox).status).toBe(0);
		expect(existsSync(join(sandbox.voidRoot, ".acode-tools-failed"))).toBe(true);
		expect(existsSync(join(sandbox.voidRoot, ".acode-tools-ready"))).toBe(false);
	} finally {
		cleanup(sandbox);
	}
});

test("fresh failure marker skips retry", () => {
	const sandbox = makeSandbox({
		tools: ["tar"],
		manager: "xbps-install",
		managerBody: "exit 1",
	});
	try {
		runEnsure(sandbox);
		writeFileSync(sandbox.log, "");
		runEnsure(sandbox);
		expect(installerLog(sandbox.log)).toBe("");
	} finally {
		cleanup(sandbox);
	}
});

test("apt manager maps xz to xz-utils", () => {
	const sandbox = makeSandbox({
		tools: ["tar"],
		manager: "apt-get",
		managerBody: `case "$*" in *xz-utils*) printf '#!/bin/sh\\nexit 0\\n' > "$STUB_BIN/xz" ;; esac\nchmod +x "$STUB_BIN/xz" 2>/dev/null || true`,
	});
	try {
		expect(runEnsure(sandbox).status).toBe(0);
		expect(installerLog(sandbox.log)).toContain("xz-utils");
		expect(existsSync(join(sandbox.voidRoot, ".acode-tools-ready"))).toBe(true);
	} finally {
		cleanup(sandbox);
	}
});

test("no package manager leaves tools unprovisioned", () => {
	const sandbox = makeSandbox({ tools: ["tar"] });
	try {
		expect(runEnsure(sandbox).status).toBe(0);
		expect(existsSync(join(sandbox.voidRoot, ".acode-tools-failed"))).toBe(true);
	} finally {
		cleanup(sandbox);
	}
});
