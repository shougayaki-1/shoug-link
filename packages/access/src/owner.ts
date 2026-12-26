export type AccessOwner = { issuer: string; subject: string; expiresAtSeconds: number };
export const accessOwnerCurrent = (owner: AccessOwner) => Number.isSafeInteger(owner.expiresAtSeconds) &&
  owner.expiresAtSeconds > 0 && Math.floor(Date.now()/1000) < owner.expiresAtSeconds;
