import {from64, remoteEndpoint, validateRelay, type RemoteCredential} from "../shared/mobile-wire.ts";

export type Target = "desktop" | "cloud";
type Saved = RemoteCredential & {target?:Target};
type Secrets = { getSecret(key:string):string|null|undefined; setSecret(key:string,value:string):void };
const active = "pi-agent-mobile-connection";

export function readPairing(storage:Secrets, target?:Target): Saved | undefined {
  const raw = storage.getSecret(target ? active + "-" + target : active);
  if (!raw) return;
  const value = JSON.parse(raw) as Saved;
  value.endpoint = remoteEndpoint(value.endpoint);
  validateRelay(value.relay, value.endpoint);
  if (from64(value.secret).length !== 32 || !/^[a-f0-9-]{36}$/.test(value.deviceId) ||
      !/^[a-f0-9-]{36}$/.test(value.hostId) || (target && target !== value.target))
    throw Error("手机连接资料损坏，请重新配对");
  return value;
}

export function savePairing(storage:Secrets, credential:RemoteCredential, target:Target, select=true) {
  const raw = JSON.stringify({...credential,target});
  storage.setSecret(active + "-" + target, raw);
  if (select) storage.setSecret(active, raw);
}

export function removePairing(storage:Secrets, target:Target) {
  storage.setSecret(active + "-" + target, "");
  storage.setSecret(active, "");
}
