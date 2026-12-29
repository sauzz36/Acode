import Page from "components/page";
import actionStack from "lib/actionStack";
import {
	hasAllFilesAccess,
	isManageExternalStorageDeclared,
	isSupported as isAllFilesAccessSupported,
	openAllFilesAccessSettings,
} from "lib/storageAccess";
import Terminal from "native/terminal/Terminal";

export default function Rootfs() {
	const page = Page("rootfs");
	const status = <p role="status" />;
	const storageStatus = <p role="status" />;
	const log = <pre className="rootfs-log" hidden />;
	const button = (
		<button type="button" className="button" onclick={install}>
			Install
		</button>
	);
	const storageButton = (
		<button
			type="button"
			className="button"
			onclick={requestStorageAccess}
		/>
	);
	const storageSection = (
		<div>
			<p>{strings["all files access"] || "All files access"}</p>
			{storageStatus}
			{storageButton}
		</div>
	);
	let installing = false;

	page.body = (
		<main id="rootfs-page" className="main scroll">
			<p>
				{strings["rootfs description"] ||
					"Linux root filesystem used by sandboxed commands and plugins."}
			</p>
			{status}
			{button}
			{storageSection}
			{log}
		</main>
	);
	page.onhide = () => actionStack.remove("rootfs");
	page.ondisconnect = () => actionStack.remove("rootfs");
	actionStack.push({ id: "rootfs", action: page.hide });
	app.append(page);
	void refresh();
	void refreshStorage();
	return page;

	async function refreshStorage() {
		if (!isAllFilesAccessSupported()) {
			storageSection.hidden = true;
			return;
		}
		storageSection.hidden = false;
		const declared = await isManageExternalStorageDeclared();
		const granted = declared && (await hasAllFilesAccess());
		storageStatus.textContent = !declared
			? strings["all files access unsupported"] || "Not supported"
			: granted
				? strings["all files access granted"] || "Granted"
				: strings["all files access denied"] || "Not granted";
		storageButton.textContent = granted
			? strings["open settings"] || "Open settings"
			: strings["grant access"] || "Grant access";
	}

	async function requestStorageAccess() {
		await openAllFilesAccessSettings();
		const onResume = () => {
			document.removeEventListener("resume", onResume);
			void refreshStorage();
		};
		document.addEventListener("resume", onResume);
	}

	async function refresh() {
		try {
			if (await Terminal.isInstalled()) {
				status.textContent =
					strings["rootfs installed"] || "Installed";
				button.textContent = strings["reinstall"] || "Reinstall";
			} else {
				status.textContent =
					strings["rootfs not installed"] || "Not installed";
				button.textContent = strings.install || "Install";
			}
		} catch (error) {
			console.error("Unable to check rootfs status:", error);
			status.textContent = strings["rootfs status unknown"] || "Unknown";
		}
	}

	async function install() {
		if (installing) return;
		installing = true;
		button.disabled = true;
		log.hidden = false;
		log.textContent = "";
		status.textContent = strings["installing..."] || "Installing...";
		try {
			const result = await Terminal.install(
				(message) => appendLog(message),
				(...parts) =>
					appendLog(
						`Error: ${parts
							.filter((entry) => entry != null)
							.map((entry) => Terminal.formatError(entry))
							.filter(Boolean)
							.join(" ")}`,
					),
			);
			await refresh();
			if (result !== true) {
				status.textContent =
					Terminal.lastInstallError ||
					(strings["rootfs install failed"] || "Install failed");
			}
		} catch (error) {
			console.error("Rootfs installation failed:", error);
			status.textContent =
				strings["rootfs install failed"] || "Install failed";
		} finally {
			installing = false;
			button.disabled = false;
		}
	}

	function appendLog(message) {
		if (message == null) return;
		const text = String(message).replace(/^(stdout|stderr)\s+/, "");
		if (!text) return;
		log.textContent += `${text}\n`;
		log.scrollTop = log.scrollHeight;
	}
}
