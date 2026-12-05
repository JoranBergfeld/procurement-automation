import sql from "mssql";

export async function rollbackSqlTransaction(transaction: sql.Transaction): Promise<void> {
  try {
    await transaction.rollback();
  } catch (error) {
    // SQL errors can abort the transaction before the driver receives this rollback.
    if (!(error instanceof sql.TransactionError && (error.code === "ENOTBEGUN" || error.code === "EABORT"))) throw error;
  }
}
