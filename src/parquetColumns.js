// Column-wise parquet reading (no row objects) for the small data files.
import { parquetRead } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';

/** Reads columns for rows [rowStart, rowEnd) into plain arrays keyed by column name. */
export async function readColumns({ file, metadata }, columns, rowStart = 0, rowEnd = Number(metadata.num_rows)) {
  const length = rowEnd - rowStart;
  const result = Object.fromEntries(columns.map((name) => [name, new Array(length)]));
  await parquetRead({
    file, metadata, columns, rowStart, rowEnd, compressors,
    onChunk: ({ columnName, columnData, rowStart: chunkStart }) => {
      const target = result[columnName];
      if (!target) return;
      for (let i = 0; i < columnData.length; i++) {
        const row = chunkStart + i;
        if (row >= rowStart && row < rowEnd) target[row - rowStart] = columnData[i];
      }
    },
  });
  return result;
}
