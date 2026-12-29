export default function Rootfs() {
	import("./rootfs").then((res) => res.default());
}
