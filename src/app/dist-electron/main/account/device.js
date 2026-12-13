import { randomBytes } from "node:crypto";
import { hostname } from "node:os";

export const newDeviceId = () => randomBytes(16).toString("hex");
export const deviceName = () => hostname().slice(0, 64);
