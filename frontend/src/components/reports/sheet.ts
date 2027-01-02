/** One description of a report, from which both the table on screen and the file are made, so they cannot differ. */
import type { CsvCell } from '@shared/csv';

/** `code` is a number or id that keeps its direction in right-to-left text. */
export type ColumnType = 'text' | 'code' | 'date' | 'money' | 'number' | 'rate';
export type Cell = string | number | null;

export interface Column {
  label: string;
  type: ColumnType;
  /** Of all rows, for the screen only. */
  total?: number;
}

export interface Sheet {
  columns: Column[];
  rows: Cell[][];
}

/** `total: 'sum'` adds the column up; a number is a total that is not the plain sum of the rows. */
export type ColumnSpec<Row> = { label: string; type?: ColumnType; value: (row: Row) => Cell; total?: number | 'sum' };

export function sheet<Row>(rows: Row[], specs: ColumnSpec<Row>[], round: (amount: number) => number): Sheet {
  const cells = rows.map((row) => specs.map((spec) => spec.value(row)));
  // Quantities have up to three decimals.
  const sum = (index: number, money: boolean) => {
    const total = cells.reduce((all, row) => all + Number(row[index]), 0);
    return money ? round(total) : Math.round(total * 1000) / 1000;
  };
  return {
    columns: specs.map(({ label, type = 'text', total }, index) => ({
      label, type, total: total === 'sum' ? sum(index, type === 'money') : total,
    })),
    rows: cells,
  };
}

/** Numbers plain, money with the currency's decimals and the currency in its heading, dates as they are. */
export function csvRows({ columns, rows }: Sheet, currency: string, decimals: number): CsvCell[][] {
  const unit = { money: currency, rate: '%' } as Partial<Record<ColumnType, string>>;
  return [
    columns.map(({ label, type }) => (unit[type] ? `${label} (${unit[type]})` : label)),
    ...rows.map((row) => row.map((value, index) => (
      columns[index].type === 'money' && typeof value === 'number' ? { value, decimals } : value
    ))),
  ];
}
