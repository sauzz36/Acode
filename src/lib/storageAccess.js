import platform from "lib/platform";
import helpers from "utils/helpers";

export function isManageExternalStorageDeclared() {
	return helpers
		.promisify(system.isManageExternalStorageDeclared)
		.then((result) => result === "true")
		.catch((error) => {
			window.log(
				"warn",
				`Unable to check MANAGE_EXTERNAL_STORAGE declaration: ${error}`,
			);
			return false;
		});
}

export function isSupported() {
	return (
		platform.localExecution &&
		Number.isInteger(window.ANDROID_SDK_INT) &&
		window.ANDROID_SDK_INT >= 30
	);
}

export function hasAllFilesAccess() {
	if (!isSupported()) return Promise.resolve(true);
	return helpers
		.promisify(system.hasGrantedStorageManager)
		.then((result) => result === "true")
		.catch((error) => {
			window.log("warn", `Unable to check all-files access: ${error}`);
			return false;
		});
}

export function openAllFilesAccessSettings() {
	return helpers.promisify(system.requestStorageManager).catch((error) => {
		window.log("error", `Unable to open all-files access settings: ${error}`);
		return "false";
	});
}
