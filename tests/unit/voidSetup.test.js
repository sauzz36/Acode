import { spawnSync } from "node:child_process";
import {
	existsSync,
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
// Preparation tests stop before unrelated writes to guest-only filesystem paths.
const setup = source.slice(
	0,
	source.indexOf("if [ ! -f /linkerconfig/ld.config.txt ]; then"),
);
const requiredPackages =
	"bash ca-certificates coreutils curl wget xz tzdata procps-ng tar gzip libstdc++";

function installedList(names = requiredPackages) {
	return names
		.split(" ")
		.filter(Boolean)
		.map((name) => `ii ${name}-1.0_1\t${name} package`)
		.join("\n");
}

function runSetup({
	installed = requiredPackages,
	addMode = "success",
	args = ["--installing"],
} = {}) {
	const directory = mkdtempSync(join(tmpdir(), "acode-void-setup-"));
	const state = join(directory, "installed");
	const log = join(directory, "xbps.log");
	writeFileSync(state, installedList(installed));
	try {
		const result = spawnSync(
			"/bin/sh",
			[
				"-c",
				`
xbps-query() {
    case "$1" in
        -l)
            cat "$VOID_STATE"
            ;;
        -Rs) return 0 ;;
    esac
}
xbps-install() {
    printf '%s\\n' "$*" >> "$VOID_LOG"
    [ "$ADD_MODE" = success ] || return 1
    shift
    for pkg in "$@"; do
        printf 'ii %s-1.0_1\\t%s package\\n' "$pkg" "$pkg" >> "$VOID_STATE"
    done
    return 0
}
${setup}
`,
				"void-setup",
				...args,
			],
			{
				encoding: "utf8",
				timeout: 5000,
				env: {
					...process.env,
					PREFIX: directory,
					VOID_ROOT: join(directory, "void"),
					VOID_STATE: state,
					VOID_LOG: log,
					ADD_MODE: addMode,
				},
			},
		);
		if (result.error) throw result.error;
		return {
			...result,
			calls: existsSync(log) ? readFileSync(log, "utf8") : "",
		};
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

test("complete Void setup avoids package operations", () => {
	const result = runSetup();
	expect(result.status).toBe(0);
	expect(result.calls).toBe("");
});

test("missing Void packages are installed and verified", () => {
	const installed = requiredPackages
		.split(" ")
		.filter((name) => !["curl", "wget", "xz"].includes(name))
		.join(" ");
	const result = runSetup({ installed });
	expect(result.status).toBe(0);
	expect(result.calls).toContain("-Syu curl wget xz");
	expect(result.stdout).toContain("Successfully installed");
});

test("package setup failure aborts installation mode", () => {
	const result = runSetup({ addMode: "fail" });
	expect(result.status).toBe(1);
	expect(result.stderr).toContain(
		"Failed to install required Void Linux packages",
	);
});

test("command execution bypasses Void package setup", () => {
	const result = runSetup({ args: ["echo", "hello"] });
	expect(result.status).toBe(0);
	expect(result.stdout.trim()).toBe("hello");
	expect(result.calls).toBe("");
});
