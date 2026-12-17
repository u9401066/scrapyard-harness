// Adapted from stablyai/orca. Copyright (c) 2026 Lovecast Inc. MIT, see LICENSE.
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const compareFileNames = collator.compare;

export type SourceControlTreeEntry = {
	path: string;
};

export type SourceControlTreeFileNode<
	Entry extends SourceControlTreeEntry = SourceControlTreeEntry,
	Area extends string = string,
> = {
	type: "file";
	key: string;
	name: string;
	path: string;
	entry: Entry;
	area: Area;
	depth: number;
};

export type SourceControlTreeDirectoryNode<
	Entry extends SourceControlTreeEntry = SourceControlTreeEntry,
	Area extends string = string,
> = {
	type: "directory";
	key: string;
	name: string;
	path: string;
	area: Area;
	depth: number;
	fileCount: number;
	children: SourceControlTreeNode<Entry, Area>[];
};

export type SourceControlTreeNode<
	Entry extends SourceControlTreeEntry = SourceControlTreeEntry,
	Area extends string = string,
> = SourceControlTreeFileNode<Entry, Area> | SourceControlTreeDirectoryNode<Entry, Area>;

type MutableDirectoryNode<Entry extends SourceControlTreeEntry, Area extends string> = Omit<
	SourceControlTreeDirectoryNode<Entry, Area>,
	"children"
> & {
	children: SourceControlTreeNode<Entry, Area>[];
	directoryChildren: Map<string, MutableDirectoryNode<Entry, Area>>;
};

function compareTreeEntriesByPath(a: SourceControlTreeEntry, b: SourceControlTreeEntry): number {
	return compareFileNames(a.path, b.path);
}

function makeDirectoryNode<Entry extends SourceControlTreeEntry, Area extends string>(
	area: Area,
	path: string,
	name: string,
	depth: number,
): MutableDirectoryNode<Entry, Area> {
	return {
		type: "directory",
		key: `dir::${area}::${path}`,
		name,
		path,
		area,
		depth,
		fileCount: 0,
		children: [],
		directoryChildren: new Map(),
	};
}

function finalizeDirectoryNode<Entry extends SourceControlTreeEntry, Area extends string>(
	node: MutableDirectoryNode<Entry, Area>,
	compareEntries: (a: Entry, b: Entry) => number,
): SourceControlTreeDirectoryNode<Entry, Area> {
	const directories: SourceControlTreeDirectoryNode<Entry, Area>[] = [];
	const files: SourceControlTreeFileNode<Entry, Area>[] = [];

	for (const child of node.children) {
		if (child.type === "directory") {
			directories.push(
				finalizeDirectoryNode(child as MutableDirectoryNode<Entry, Area>, compareEntries),
			);
		} else {
			files.push(child);
		}
	}

	// Use the same numeric ordering for directories and file rows.
	directories.sort((a, b) => compareFileNames(a.name, b.name));
	files.sort((a, b) => compareEntries(a.entry, b.entry));
	const fileCount =
		files.length + directories.reduce((count, directory) => count + directory.fileCount, 0);

	return {
		type: "directory",
		key: node.key,
		name: node.name,
		path: node.path,
		area: node.area,
		depth: node.depth,
		fileCount,
		children: [...directories, ...files],
	};
}

export function buildSourceControlTree<
	Entry extends SourceControlTreeEntry = SourceControlTreeEntry,
	Area extends string = string,
>(
	area: Area,
	entries: Entry[],
	compareEntries: (a: Entry, b: Entry) => number = compareTreeEntriesByPath,
): SourceControlTreeNode<Entry, Area>[] {
	const root = makeDirectoryNode<Entry, Area>(area, "", "", -1);

	for (const entry of entries) {
		// Git separates paths with '/' on every OS; a backslash is part of a POSIX file name.
		const segments = entry.path.split("/").filter(Boolean);
		if (segments.length === 0) {
			continue;
		}

		let parent = root;
		// Build ancestor strings only on misses; slice/join per segment was quadratic in depth during every filter keystroke.
		let ancestorPath = "";
		for (let index = 0; index < segments.length - 1; index += 1) {
			const name = segments[index];
			ancestorPath = ancestorPath ? `${ancestorPath}/${name}` : name;
			let dir = parent.directoryChildren.get(name);
			if (!dir) {
				dir = makeDirectoryNode<Entry, Area>(area, ancestorPath, name, index);
				parent.directoryChildren.set(name, dir);
				parent.children.push(dir);
			}
			parent = dir;
		}

		const fileName = segments[segments.length - 1];
		parent.children.push({
			type: "file",
			key: `${area}::${entry.path}`,
			name: fileName,
			path: segments.join("/"),
			entry,
			area,
			depth: segments.length - 1,
		});
	}

	return finalizeDirectoryNode(root, compareEntries).children;
}

export function flattenSourceControlTree<Entry extends SourceControlTreeEntry, Area extends string>(
	nodes: readonly SourceControlTreeNode<Entry, Area>[],
	collapsedDirectoryKeys: ReadonlySet<string>,
): SourceControlTreeNode<Entry, Area>[] {
	const result: SourceControlTreeNode<Entry, Area>[] = [];

	const visit = (node: SourceControlTreeNode<Entry, Area>): void => {
		result.push(node);
		if (node.type === "directory" && !collapsedDirectoryKeys.has(node.key)) {
			for (const child of node.children) {
				visit(child);
			}
		}
	};

	for (const node of nodes) {
		visit(node);
	}

	return result;
}

export function compactSourceControlTree<Entry extends SourceControlTreeEntry, Area extends string>(
	nodes: SourceControlTreeNode<Entry, Area>[],
): SourceControlTreeNode<Entry, Area>[] {
	const compactNode = (
		node: SourceControlTreeNode<Entry, Area>,
		depth: number,
	): SourceControlTreeNode<Entry, Area> => {
		if (node.type === "file") {
			return { ...node, depth };
		}

		const names = [node.name];
		let compacted = node;
		while (compacted.children.length === 1 && compacted.children[0]?.type === "directory") {
			compacted = compacted.children[0];
			names.push(compacted.name);
		}

		// Compact single-folder chains in sparse changed-file trees without changing file identity.
		return {
			...compacted,
			name: names.join("/"),
			depth,
			children: compacted.children.map((child) => compactNode(child, depth + 1)),
		};
	};

	return nodes.map((node) => compactNode(node, 0));
}
