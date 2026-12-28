// Runs the tests (`node test/run.ts server` or `page`) in a copy of this repository whose `node_modules` is a link.
// A test builds the plugin as a Pi does, and that build refuses Pi Roam's contracts (`/v1/sessions`, ...) while Pi Roam
// lies inside the plugin's own folder, as `npm install` puts it. The tests see the fake Android SDK only: they never
// touch this machine's devices.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const repository = join(import.meta.dirname, "..");
const page = process.argv[2] === "page";
const folder = realpathSync(mkdtempSync(join(tmpdir(), "narkatee-android-test-")));
const copy = join(folder, "narkatee-android");
try {
	cpSync(repository, copy, {
		recursive: true,
		filter: (path) => !["node_modules", ".git"].includes(basename(path)),
	});
	symlinkSync(join(repository, "node_modules"), join(copy, "node_modules"), "dir");
	const { status } = spawnSync(
		process.execPath,
		[
			"--disable-warning=ExperimentalWarning",
			"--import",
			"@earendil-works/pi-roam/v1/testing/register",
			"--test",
			"--test-timeout=120000",
			...(page ? ["--test-force-exit"] : []),
			...(page ? ["test/*.test.tsx", "test/session.test.ts"] : ["test/*.test.ts"]),
		],
		{
			cwd: copy,
			stdio: "inherit",
			env: {
				...process.env,
				ANDROID_HOME: join(copy, "test", "fake-sdk"),
				TMPDIR: folder,
				...(page ? { PI_ROAM_BROWSER_TESTS: "1" } : {}),
			},
		},
	);
	process.exitCode = status ?? 1;
} finally {
	rmSync(folder, { recursive: true, force: true });
}
