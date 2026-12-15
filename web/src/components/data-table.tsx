import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { count } from '../format.js';
import { Icon } from '../icons.js';

export interface Column<T> {
	readonly key: string;
	readonly title: string;
	readonly isNumber?: boolean;
	/** What the column sorts by. Without it the column cannot be sorted. */
	readonly value?: (row: T) => number | string;
	readonly render: (row: T) => ReactNode;
}

interface Sort { readonly key: string; readonly isDescending: boolean }
interface DataTableProps<T> {
	readonly label: string;
	readonly rows: readonly T[];
	readonly columns: ReadonlyArray<Column<T>>;
	readonly rowKey: (row: T) => string;
	readonly initialSort?: Sort;
}

const PAGE = 100;

export function DataTable<T>({ label, rows, columns, rowKey, initialSort }: DataTableProps<T>): ReactElement {
	const [sort, setSort] = useState<Sort | null>(initialSort ?? null);
	const [shown, setShown] = useState(PAGE);
	const sorted = useMemo(() => {
		const value = columns.find(column => column.key === sort?.key)?.value;
		if (!sort || !value) return rows;
		const direction = sort.isDescending ? -1 : 1;
		return rows.toSorted((a, b) => direction * compare(value(a), value(b)));
	}, [rows, columns, sort]);

	const sortBy = (column: Column<T>): void => setSort(current => ({
		key: column.key,
		isDescending: current?.key === column.key ? !current.isDescending : Boolean(column.isNumber),
	}));
	const order = (column: Column<T>): 'ascending' | 'descending' | 'none' | undefined => {
		if (!column.value) return undefined;
		if (sort?.key !== column.key) return 'none';
		return sort.isDescending ? 'descending' : 'ascending';
	};

	return (
		<>
			<div className="table-scroll">
				<table className="table">
					<caption className="visually-hidden">{label}</caption>
					<thead>
						<tr>
							{columns.map(column => (
								<th key={column.key} scope="col" className={column.isNumber ? 'number' : undefined} aria-sort={order(column)}>
									{column.value
										? <button type="button" className="sort" onClick={() => sortBy(column)}>{column.title}<Icon name="chevronDown" size={12} /></button>
										: column.title}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{sorted.slice(0, shown).map(row => (
							<tr key={rowKey(row)}>
								{columns.map(column => <td key={column.key} className={column.isNumber ? 'number' : undefined}>{column.render(row)}</td>)}
							</tr>
						))}
					</tbody>
				</table>
			</div>
			{sorted.length > shown && (
				<div className="table-more">
					<button type="button" className="button small" onClick={() => setShown(current => current + PAGE)}>
						Show {Math.min(PAGE, sorted.length - shown)} more
					</button>
					<span className="muted">{count(shown)} of {count(sorted.length)}</span>
				</div>
			)}
		</>
	);
}

function compare(a: number | string, b: number | string): number {
	return typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true });
}
