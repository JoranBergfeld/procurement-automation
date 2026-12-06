// Reads the row identities out of a SQLite session changeset (https://sqlite.org/sessionintro.html). node:sqlite can
// produce and apply changesets but not iterate them, so the documented binary format is decoded here. Only primary-key
// values are needed: the ledger store re-reads each touched row's committed state from the local database.

export type ChangesetValue = bigint | number | string | Uint8Array | null;
export type ChangedRow = { table: string; pkColumns: number[]; key: ChangesetValue[] };

const INSERT = 18;
const DELETE = 9;
const UPDATE = 23;

export function changedRows(changeset: Uint8Array): ChangedRow[] {
  const bytes = Buffer.from(changeset.buffer, changeset.byteOffset, changeset.byteLength);
  const rows: ChangedRow[] = [];
  let offset = 0;
  let table: { name: string; pk: boolean[] } | undefined;
  const varint = () => {
    let value = 0;
    for (let i = 0; i < 9; i++) {
      const byte = bytes[offset++];
      if (byte === undefined) throw new Error("Truncated changeset");
      value = value * 128 + (byte & 0x7f);
      if ((byte & 0x80) === 0) return value;
    }
    throw new Error("Changeset varint is too long");
  };
  const value = (): ChangesetValue | undefined => {
    const type = bytes[offset++];
    switch (type) {
      case 0: return undefined;
      case 1: { const v = bytes.readBigInt64BE(offset); offset += 8; return v; }
      case 2: { const v = bytes.readDoubleBE(offset); offset += 8; return v; }
      case 3: case 4: {
        const length = varint();
        const slice = bytes.subarray(offset, offset + length);
        if (slice.length !== length) throw new Error("Truncated changeset");
        offset += length;
        return type === 3 ? slice.toString("utf8") : new Uint8Array(slice);
      }
      case 5: return null;
      default: throw new Error(`Unknown changeset value type ${type}`);
    }
  };
  const record = () => Array.from({ length: table!.pk.length }, value);
  while (offset < bytes.length) {
    const op = bytes[offset++];
    if (op === 0x54) {
      const columns = varint();
      const pk = Array.from(bytes.subarray(offset, offset + columns), (flag) => flag !== 0);
      offset += columns;
      const end = bytes.indexOf(0, offset);
      if (end < 0) throw new Error("Truncated changeset");
      table = { name: bytes.toString("utf8", offset, end), pk };
      offset = end + 1;
      continue;
    }
    if (!table || ![INSERT, DELETE, UPDATE].includes(op)) throw new Error(`Unexpected changeset operation ${op}`);
    offset++; // indirect flag: set for trigger-made changes, which are replicated like any other row.
    const values = record();
    if (op === UPDATE) record();
    const pkColumns = table.pk.flatMap((isKey, index) => (isKey ? [index] : []));
    const key = pkColumns.map((index) => values[index]);
    if (key.some((part) => part === undefined)) throw new Error("Changeset row lacks its primary key");
    rows.push({ table: table.name, pkColumns, key: key as ChangesetValue[] });
  }
  return rows;
}
