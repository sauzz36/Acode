import { file, resolveLocalFileSystemURL } from "../file";
import { FileEntry } from "../file/entries";
import NativeFileReader from "../file/FileReader";
import http from "../http/advanced-http";
import bridge from "../bridge";
import runtime from "../runtime";
import system from "../system";
import Alpine from "./Alpine";
import Executor from "./Executor";

const rootfsInstaller = bridge("RootfsInstaller");

const VOID_DOWNLOAD_BASE =
	"https://repo-default.voidlinux.org/live/20250202/";

const architectures = {
	"arm64-v8a": {
		axsArchitecture: "arm64",
		fileName: "void-aarch64-ROOTFS-20250202.tar.xz",
		sha256: "01a30f17ae06d4d5b322cd579ca971bc479e02cc284ec1e5a4255bea6bac3ce6",
	},
	"armeabi-v7a": {
		axsArchitecture: "armv7",
		fileName: "void-armv7l-ROOTFS-20250202.tar.xz",
		sha256: "1b8911b43c0dc35ad56c158e06a277ccf0cabe94dcdde4d5a05771a48a621edc",
	},
	x86_64: {
		axsArchitecture: "x86_64",
		fileName: "void-x86_64-ROOTFS-20250202.tar.xz",
		sha256: "3f48e6673ac5907a897d913c97eb96edbfb230162731b4016562c51b3b8f1876",
	},
} as const;

const Terminal = {
	lastInstallError: "",
	legacyHomeMigrated: false,
	/**
	 * Starts the AXS environment by writing init scripts and executing the sandbox.
	 * @param {boolean} [installing=false] - Whether AXS is being started during installation.
	 * @param {Function} [logger=console.log] - Function to log standard output.
	 * @param {Function} [errorLogger=console.error] - Function to log errors.
	 * @returns {Promise<boolean>} - Returns true if installation completes with exit code 0, void if not installing
	 */
	async startAxs(
		installing = false,
		logger = console.log,
		errorLogger = console.error,
		failsafe = false,
	) {
		const filesDir = await new Promise<string>((resolve, reject) => {
			system.getFilesDir(resolve, reject);
		});
		const failsafeArg = failsafe ? "--failsafe" : "";
		const [initVoid, rmWrapper, initSandbox] = await Promise.all([
			readAsset("init-void.sh"),
			readAsset("rm-wrapper.sh"),
			readAsset("init-sandbox.sh"),
		]);
		await this.migrateLegacyHome();
		const isFdroid = await Executor.execute("echo $FDROID");
		if (isFdroid !== "true") {
			//the symlink must be updated everytime because the symlinks to native libs can break after app updates
			await Executor.execute(
				"rm -f $PREFIX/axs && ln -s $NATIVE_DIR/libaxs.so $PREFIX/axs",
			);
		}
		await writeText(`${filesDir}/init-void.sh`, initVoid);
		await writeText(`${filesDir}/init-sandbox.sh`, initSandbox);
		await deleteFile(`${filesDir}/void/usr/bin/rm`).catch(() => {});
		await writeText(`${filesDir}/void/usr/bin/rm`, rmWrapper);
		await setExec(`${filesDir}/void/usr/bin/rm`, true);
		if (installing) {
			return new Promise((resolve, reject) => {
				let lastError = "";
				Executor.start("sh", (type, data) => {
					//console[type === "stderr" ? "error" : "log"](`[AXS] ${data}`);
					logger(`${type} ${data}`);
					if (type === "stderr" && data) {
						lastError = lastError ? `${lastError}\n${data}` : data;
					}

					// Check for exit code during installation
					if (type === "exit") {
						const success = data === "0";
						if (!success) {
							this.lastInstallError = lastError
								? `Sandbox configuration failed with exit code ${data}: ${lastError}`
								: `Sandbox configuration failed with exit code ${data}`;
						}
						resolve(success);
					}
				})
					.then(async (uuid) => {
						await Executor.write(
							uuid,
							`source ${filesDir}/init-sandbox.sh ${installing ? "--installing" : ""} ${failsafeArg}; exit`,
						);
					})
					.catch((error) => {
						const message = `Failed to start AXS: ${formatError(error)}`;
						this.lastInstallError = message;
						errorLogger(message);
						resolve(false);
					});
			});
		} else {
			try {
				const uuid = await Executor.start("sh", (type, data) => {
					//console[type === "stderr" ? "error" : "log"](`[AXS] ${data}`);
					logger(`${type} ${data}`);
				});
				await Executor.write(
					uuid,
					`source ${filesDir}/init-sandbox.sh ${installing ? "--installing" : ""} ${failsafeArg}; exit`,
				);
			} catch (error) {
				const message = `Failed to start AXS: ${formatError(error)}`;
				errorLogger(message);
				throw new Error(message);
			}
		}
	},
	/**
	 * Stops the AXS process by forcefully killing it.
	 * @returns {Promise<void>}
	 */
	async stopAxs() {
		await Executor.execute(`kill -KILL $(cat $PREFIX/pid)`);
	},
	/**
	 * Checks if the AXS process is currently running.
	 * @returns {Promise<boolean>} - `true` if AXS is running, `false` otherwise.
	 */
	async isAxsRunning() {
		const filesDir = await new Promise<string>((resolve, reject) => {
			system.getFilesDir(resolve, reject);
		});
		const pidExists = await new Promise((resolve, reject) => {
			system.fileExists(
				`${filesDir}/pid`,
				false,
				(result) => {
					resolve(Number(result) === 1);
				},
				reject,
			);
		});
		if (!pidExists) return false;
		const result = await Executor.BackgroundExecutor.execute(
			`kill -0 $(cat $PREFIX/pid) 2>/dev/null && echo "true" || echo "false"`,
		);
		return String(result).toLowerCase() === "true";
	},
	/**
	 * Installs Void Linux by downloading the official rootfs, verifying its
	 * SHA-256 checksum, decompressing it and extracting it into persistent
	 * storage. Also sets up additional dependencies for F-Droid variant.
	 * @param {Function} [logger=console.log] - Function to log standard output.
	 * @param {Function} [errorLogger=console.error] - Function to log errors.
	 * @returns {Promise<boolean>} - Returns true if installation completes with exit code 0
	 */
	async install(logger = console.log, errorLogger = console.error) {
		if (!(await this.isSupported())) return false;
		const isFdroid = await Executor.execute("echo $FDROID");
		this.lastInstallError = "";
		try {
			// Preserve legacy terminal files before wiping the old environment.
			await this.migrateLegacyHome();
			//cleanup before install
			await this.uninstall();
		} catch (e) {
			//suppress error
		}
		const filesDir = await new Promise<string>((resolve, reject) => {
			system.getFilesDir(resolve, reject);
		});
		const arch = await new Promise<string>((resolve, reject) => {
			system.getArch(resolve, reject);
		});
		try {
			const architecture =
				architectures[arch as keyof typeof architectures];
			if (!architecture) {
				throw new Error(`Unsupported architecture: ${arch}`);
			}
			if (isFdroid === "true") {
				const buildUrl = (...parts: string[]) => parts.join("");
				const strings = {
					protocol: ["ht", "tps", ":", "//"],
					githubDomain: ["git", "hub", ".", "com"],
					acodeFoundation: ["Acode", "-", "Foundation"],
					acodeRepo: ["A", "code"],
					bajrangCoder: ["bajrang", "Coder"],
					acodexServer: ["acodex", "_", "server"],
				};
				const githubReleaseBase = buildUrl(
					...strings.protocol,
					...strings.githubDomain,
					"/",
					...strings.bajrangCoder,
					"/",
					...strings.acodexServer,
					"/releases/latest/download/",
				);
				const axsUrl = buildUrl(
					githubReleaseBase,
					"axs-pie-android-",
					architecture.axsArchitecture,
				);
				logger("⬇️  Downloading axs...");
				await downloadFile(axsUrl, `${filesDir}/axs`, "AXS");
			}
			const archivePath = `${filesDir}/void.tar.xz`;
			const tarPath = `${filesDir}/void.tar`;
			logger("⬇️  Downloading Void Linux rootfs...");
			await downloadFile(
				`${VOID_DOWNLOAD_BASE}${architecture.fileName}`,
				archivePath,
				"Void Linux rootfs",
			);
			logger("🔐  Verifying rootfs integrity...");
			await rootfsInstaller("prepare", [
				archivePath,
				tarPath,
				architecture.sha256,
			]);
			logger("📁  Setting up directories...");
			await ensureDir(`${filesDir}/.downloaded`);
			const voidDir = `${filesDir}/void`;
			await ensureDir(voidDir);
			logger("📦  Extracting sandbox filesystem...");
			await Executor.execute(
				`tar --no-same-owner -xf ${tarPath} -C ${voidDir}`,
			);
			logger("⚙️  Applying basic configuration...");
			await writeText(
				`${voidDir}/etc/resolv.conf`,
				`nameserver 8.8.4.4 \nnameserver 8.8.8.8`,
			);
			// Preserve the real rm binary; the wrapper script installed at
			// usr/bin/rm delegates directory removal to it.
			await Executor.execute(
				`mkdir -p ${voidDir}/usr/libexec && cp -f ${voidDir}/usr/bin/rm ${voidDir}/usr/libexec/acode-rm`,
			);
			await Executor.execute(`rm -f ${archivePath} ${tarPath}`);
			logger("✅  Extraction complete");
			await ensureDir(`${filesDir}/.extracted`);
			logger("⚙️  Updating sandbox environment...");
			const installResult = await this.startAxs(true, logger, errorLogger);
			if (!installResult) {
				throw new Error(
					this.lastInstallError || "Sandbox configuration failed.",
				);
			}
			return installResult;
		} catch (e) {
			const message = formatError(e);
			this.lastInstallError = message;
			errorLogger(`Installation failed: ${message}`);
			console.error("Installation failed:", e);
			return false;
		}
	},
	/**
	 * Checks if the Void Linux sandbox is already installed.
	 * @returns {Promise<boolean>} - Returns true if all required files and directories exist.
	 */
	isInstalled() {
		return new Promise(async (resolve, reject) => {
			const filesDir = await new Promise<string>((resolve, reject) => {
				system.getFilesDir(resolve, reject);
			});
			const voidExists = await new Promise((resolve, reject) => {
				system.fileExists(
					`${filesDir}/void`,
					false,
					(result) => {
						resolve(Number(result) === 1);
					},
					reject,
				);
			});
			const downloaded =
				voidExists &&
				(await new Promise((resolve, reject) => {
					system.fileExists(
						`${filesDir}/.downloaded`,
						false,
						(result) => {
							resolve(Number(result) === 1);
						},
						reject,
					);
				}));
			const extracted =
				voidExists &&
				(await new Promise((resolve, reject) => {
					system.fileExists(
						`${filesDir}/.extracted`,
						false,
						(result) => {
							resolve(Number(result) === 1);
						},
						reject,
					);
				}));
			const configured =
				voidExists &&
				(await new Promise((resolve, reject) => {
					system.fileExists(
						`${filesDir}/.configured`,
						false,
						(result) => {
							resolve(Number(result) === 1);
						},
						reject,
					);
				}));
			resolve(voidExists && downloaded && extracted && configured);
		});
	},
	/**
	 * Checks if the current device architecture is supported.
	 * @returns {Promise<boolean>} - `true` if architecture is supported, otherwise `false`.
	 */
	isSupported() {
		return new Promise((resolve, reject) => {
			system.getArch((arch) => {
				resolve(["arm64-v8a", "armeabi-v7a", "x86_64"].includes(arch));
			}, reject);
		});
	},
	/**
	 * Creates a backup of the Void Linux installation
	 * @async
	 * @function backup
	 * @description Creates a compressed tar archive of the sandbox installation
	 * @returns {Promise<string>} Promise that resolves to the file URI of the created backup file (aterm_backup.tar)
	 * @throws {string} Rejects with "Sandbox is not installed." if the sandbox is not currently installed
	 * @throws {string} Rejects with command output if backup creation fails
	 * @example
	 * try {
	 *   const backupPath = await backup();
	 *   console.log(`Backup created at: ${backupPath}`);
	 * } catch (error) {
	 *   console.error(`Backup failed: ${error}`);
	 * }
	 */
	backup() {
		return new Promise(async (resolve, reject) => {
			if (!(await this.isInstalled())) {
				reject("Sandbox is not installed.");
				return;
			}
			const cmd = `
            set -e
            INCLUDE_FILES="void .downloaded .extracted .configured axs"
            EXCLUDE="--exclude=void/data --exclude=void/system --exclude=void/vendor --exclude=void/sdcard --exclude=void/storage --exclude=void/public --exclude=void/apex --exclude=void/odm --exclude=void/product --exclude=void/system_ext --exclude=void/linkerconfig --exclude=void/proc --exclude=void/sys --exclude=void/dev --exclude=void/run --exclude=void/tmp"
            tar -cf "$PREFIX/aterm_backup.tar" -C "$PREFIX" $EXCLUDE $INCLUDE_FILES
            echo "ok"
            `;
			const result = await Executor.execute(cmd);
			if (result === "ok") {
				resolve(file.dataDirectory + "aterm_backup.tar");
			} else {
				reject(result);
			}
		});
	},
	/**
	 * Restores the sandbox installation from a backup file
	 * @async
	 * @function restore
	 * @description Restores the sandbox installation from a previously created backup file (aterm_backup.tar).
	 * This function stops any running sandbox processes, removes existing installation files, and extracts
	 * the backup to restore the previous state. The backup file must exist in the expected location.
	 * @returns {Promise<string>} Promise that resolves to "ok" when restoration completes successfully
	 * @throws {string} Rejects with "Backup File does not exist" if aterm_backup.tar is not found
	 * @throws {string} Rejects with command output if restoration fails
	 * @example
	 * try {
	 *   await restore();
	 *   console.log("Sandbox installation restored successfully");
	 * } catch (error) {
	 *   console.error(`Restore failed: ${error}`);
	 * }
	 */
	restore() {
		return new Promise(async (resolve, reject) => {
			if (await this.isAxsRunning()) {
				await this.stopAxs();
			}
			const cmd = `
            set -e

            INCLUDE_FILES="$PREFIX/void $PREFIX/.downloaded $PREFIX/.extracted $PREFIX/.configured $PREFIX/axs"

            for item in $INCLUDE_FILES; do
                rm -rf -- "$item"
            done

            tar -xf $PREFIX/aterm_backup.* -C "$PREFIX"
            echo "ok"
            `;
			const result = await Executor.BackgroundExecutor.execute(cmd);
			if (result === "ok") {
				resolve(result);
			} else {
				reject(result);
			}
		});
	},
	/**
	 * Uninstalls the sandbox (Void Linux) installation
	 * @async
	 * @function uninstall
	 * @description Completely removes the sandbox installation from the device by deleting all
	 * sandbox-related files and directories. This function stops any running sandbox processes before
	 * removal. NOTE: This does not perform cleanup of $PREFIX
	 * @returns {Promise<string>} Promise that resolves to "ok" when uninstallation completes successfully
	 * @throws {string} Rejects with command output if uninstallation fails
	 * @example
	 * try {
	 *   await uninstall();
	 *   console.log("Sandbox installation removed successfully");
	 * } catch (error) {
	 *   console.error(`Uninstall failed: ${error}`);
	 * }
	 */
	uninstall() {
		return new Promise(async (resolve, reject) => {
			if (await this.isAxsRunning()) {
				await this.stopAxs();
			}
			const cmd = `
            set -e

            INCLUDE_FILES="$PREFIX/void $PREFIX/alpine $PREFIX/.downloaded $PREFIX/.extracted $PREFIX/.configured $PREFIX/axs $PREFIX/void.tar $PREFIX/void.tar.xz $PREFIX/libtalloc.so.2 $PREFIX/libproot-xed.so $PREFIX/libproot.so $PREFIX/libproot32.so"

            for item in $INCLUDE_FILES; do
                rm -rf -- "$item"
            done

            echo "ok"
            `;
			const result = await Executor.BackgroundExecutor.execute(cmd);
			if (result === "ok") {
				resolve(result);
			} else {
				reject(result);
			}
		});
	},
	/**
	 * Migrates the legacy terminal home directories into public/MIGRATE.
	 * Older builds stored user files under alpine/home and alpine/root.
	 * After /home, /root and /public were merged into a single public
	 * directory, any files still left in the old locations are copied
	 * into public/MIGRATE (keeping their source structure) so nothing is
	 * hidden or lost. This is a no-op once the migration has run.
	 * @returns {Promise<void>}
	 */
	async migrateLegacyHome() {
		if (this.legacyHomeMigrated) return;
		try {
			const cmd = `
                MIGRATE="$PREFIX/public/MIGRATE"

                # Already migrated
                [ -e "$MIGRATE/.migrated" ] && exit 0

                COPIED=false

                if [ -d "$PREFIX/alpine/home" ] && [ -n "$(find "$PREFIX/alpine/home" -mindepth 1 -maxdepth 1 2>/dev/null | head -n 1)" ]; then
                    mkdir -p "$MIGRATE/home"
                    if cp -a "$PREFIX/alpine/home/." "$MIGRATE/home/"; then
                        COPIED=true
                    else
                        exit 1
                    fi
                fi

                if [ -d "$PREFIX/alpine/root" ] && [ -n "$(find "$PREFIX/alpine/root" -mindepth 1 -maxdepth 1 2>/dev/null | head -n 1)" ]; then
                    mkdir -p "$MIGRATE/root"
                    if cp -a "$PREFIX/alpine/root/." "$MIGRATE/root/"; then
                        COPIED=true
                    else
                        exit 1
                    fi
                fi

                # Mark as migrated so this only runs once
                if [ "$COPIED" = "true" ]; then
                    touch "$MIGRATE/.migrated"
                fi
            `;
			await Executor.BackgroundExecutor.execute(cmd);
			this.legacyHomeMigrated = true;
		} catch (error) {
			console.error(
				"Failed to migrate legacy terminal home:",
				formatError(error),
			);
		}
	},
	formatError,
};
function readAsset(assetPath: string, callback?: (text: string) => void) {
	const assetUrl = "file:///android_asset/" + assetPath;
	const promise = new Promise<string>((resolve, reject) => {
		resolveLocalFileSystemURL(
			assetUrl,
			(fileEntry) => {
				if (!(fileEntry instanceof FileEntry)) {
					reject(new Error("Asset is not a file"));
					return;
				}
				fileEntry.file((file) => {
					const reader = new NativeFileReader();
					reader.onloadend = () => resolve(String(reader.result));
					reader.onerror = () =>
						reject(reader.error || new Error(`Failed to read ${assetPath}`));
					reader.readAsText(file);
				}, reject);
			},
			reject,
		);
	});
	if (callback) {
		promise.then(callback).catch(console.error);
	}
	return promise;
}
function fileExists(path: string) {
	return new Promise((resolve, reject) => {
		system.fileExists(
			path,
			false,
			(result) => {
				resolve(Number(result) === 1);
			},
			reject,
		);
	});
}
async function ensureDir(path: string) {
	if (await fileExists(path)) return;
	await new Promise((resolve, reject) => {
		system.mkdirs(path, resolve, reject);
	});
}
function writeText(path: string, content: string) {
	return new Promise((resolve, reject) => {
		system.writeText(path, content, resolve, reject);
	});
}
function deleteFile(path: string) {
	return new Promise((resolve, reject) => {
		system.deleteFile(path, resolve, reject);
	});
}
function setExec(path: string, executable: boolean) {
	return new Promise((resolve, reject) => {
		system.setExec(path, executable, resolve, reject);
	});
}
function downloadFile(url: string, destination: string, label: string) {
	return new Promise((resolve, reject) => {
		http.downloadFile(
			url,
			{},
			{},
			`file://${destination}`,
			resolve,
			(error) =>
				reject(new Error(`${label} download failed: ${formatError(error)}`)),
		);
	});
}
function formatError(error: unknown) {
	if (error == null) return "Unknown error";
	if (error instanceof Error) return error.message || String(error);
	if (typeof error === "string") return error || "Unknown error";
	if (typeof error === "object") {
		const details = error as Record<string, unknown>;
		const parts = [];
		if (details.status != null) parts.push(`status ${details.status}`);
		if (details.error) parts.push(String(details.error));
		if (details.message) parts.push(String(details.message));
		if (details.exception) parts.push(String(details.exception));
		if (details.url) parts.push(`URL: ${details.url}`);
		if (parts.length) return parts.join(" - ");
		try {
			return JSON.stringify(error);
		} catch (jsonError) {
			return String(error);
		}
	}
	return String(error);
}
export default runtime.platformId === "ios"
	? Object.assign(Terminal, Alpine)
	: Terminal;
