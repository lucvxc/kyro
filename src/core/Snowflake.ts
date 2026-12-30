export function isSnowflake(value: string): boolean {
  return /^\d{15,22}$/.test(value);
}

export function snowflake(value: string | bigint): bigint {
  return typeof value === "bigint" ? value : BigInt(value);
}

export function snowflakeString(value: string | bigint): string {
  return String(value);
}
