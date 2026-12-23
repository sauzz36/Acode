import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

const source = readFileSync(
	new URL(
		"../../platforms/android/app/src/main/assets/init-sandbox.sh",
		import.meta.url,
	),
	"utf8",
);

const blockStart = source.indexOf("SANDBOX_ROOT=");
const blockEndMarker = "export VOID_ROOT=$SANDBOX_ROOT";
const selectionBlock = source.slice(
	blockStart,
	source.indexOf(blockEndMarker) + blockEndMarker.length,
);

function makeRootfs(prefix, name, { withShell = true } = {}) {
	const rootfs = join(prefix, "distros", name, "rootfs");
	mkdirSync(join(rootfs, "usr", "bin"), { recursive: true });
	if (withShell) {
		symlinkSync("usr/bin", join(rootfs, "bin"));
		writeFileSync(join(rootfs, "usr", "bin", "dash"), "#!/bin/sh\n");
		symlinkSync("dash", join(rootfs, "usr", "bin", "sh"));
	}
	return rootfs;
}

function selectRoot(prefix, env = {}) {
	const result = spawnSync(
		"/bin/sh",
		[
			"-c",
			`PREFIX=${JSON.stringify(prefix)}
${selectionBlock}
printf '%s' "$SANDBOX_ROOT"`,
		],
		{ encoding: "utf8", timeout: 5000, env: { ...process.env, ...env } },
	);
	if (result.error) throw result.error;
	expect(result.status).toBe(0);
	return result.stdout;
}

function fixture(setup) {
	const prefix = mkdtempSync(join(tmpdir(), "acode-sandbox-root-"));
	try {
		mkdirSync(join(prefix, "void"), { recursive: true });
		setup(prefix);
		return prefix;
	} catch (error) {
		rmSync(prefix, { recursive: true, force: true });
		throw error;
	}
}

test("sandbox proot root and shm bind use the selected rootfs", () => {
	expect(source).toContain('-b $SANDBOX_ROOT/tmp:/dev/shm');
	expect(source).toContain('-r $SANDBOX_ROOT');
	expect(source).not.toContain("-r $PREFIX/void");
});

test("active distro from distro-manager.json is preferred", () => {
	const prefix = fixture((dir) => {
		makeRootfs(dir, "void");
		makeRootfs(dir, "debian");
		writeFileSync(
			join(dir, "distro-manager.json"),
			'{"installed":{},"activeDistro":"debian"}',
		);
	});
	try {
		expect(selectRoot(prefix)).toBe(join(prefix, "distros", "debian", "rootfs"));
	} finally {
		rmSync(prefix, { recursive: true, force: true });
	}
});

test("glob fallback picks first valid distro rootfs", () => {
	const prefix = fixture((dir) => {
		makeRootfs(dir, "void");
		makeRootfs(dir, "debian");
	});
	try {
		expect(selectRoot(prefix)).toBe(join(prefix, "distros", "debian", "rootfs"));
	} finally {
		rmSync(prefix, { recursive: true, force: true });
	}
});

test("path traversal in activeDistro is rejected", () => {
	const prefix = fixture((dir) => {
		makeRootfs(dir, "void");
		writeFileSync(
			join(dir, "distro-manager.json"),
			'{"activeDistro":"../../escape"}',
		);
	});
	try {
		expect(selectRoot(prefix)).toBe(join(prefix, "distros", "void", "rootfs"));
	} finally {
		rmSync(prefix, { recursive: true, force: true });
	}
});

test("activeDistro pointing at missing rootfs falls back to glob", () => {
	const prefix = fixture((dir) => {
		makeRootfs(dir, "void");
		writeFileSync(
			join(dir, "distro-manager.json"),
			'{"activeDistro":"arch"}',
		);
	});
	try {
		expect(selectRoot(prefix)).toBe(join(prefix, "distros", "void", "rootfs"));
	} finally {
		rmSync(prefix, { recursive: true, force: true });
	}
});

test("rootfs without shell is skipped", () => {
	const prefix = fixture((dir) => {
		makeRootfs(dir, "void", { withShell: false });
	});
	try {
		expect(selectRoot(prefix)).toBe(join(prefix, "void"));
	} finally {
		rmSync(prefix, { recursive: true, force: true });
	}
});

test("no distros falls back to PREFIX/void", () => {
	const prefix = fixture(() => {});
	try {
		expect(selectRoot(prefix)).toBe(join(prefix, "void"));
	} finally {
		rmSync(prefix, { recursive: true, force: true });
	}
});

test("ACODE_SANDBOX_ROOT override wins when valid", () => {
	const prefix = fixture((dir) => {
		makeRootfs(dir, "void");
		makeRootfs(dir, "custom");
	});
	try {
		const custom = join(prefix, "distros", "custom", "rootfs");
		expect(selectRoot(prefix, { ACODE_SANDBOX_ROOT: custom })).toBe(custom);
	} finally {
		rmSync(prefix, { recursive: true, force: true });
	}
});
