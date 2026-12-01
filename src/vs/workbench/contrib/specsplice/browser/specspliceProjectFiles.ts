import { basename, dirname, isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';

export const specspliceMetadataNames = ['.ordito', '.ade'] as const;
export const specspliceImportedModelNames = ['model.ordito.json', 'model.ade.json'] as const;

export function isSpecspliceMetadataDirectory(resource: URI): boolean {
	return specspliceMetadataNames.some(name => name === basename(resource));
}

export function isSpecspliceImportedModel(resource: URI): boolean {
	return specspliceImportedModelNames.some(name => name === basename(resource));
}

export function isSpecspliceProjectModelPath(path: string): boolean {
	return specspliceMetadataNames.some(name => path === `${name}/model.json` || path.endsWith(`/${name}/model.json`));
}

export function specspliceSnapshotMetadataDirectory(root: URI, snapshot: string): URI {
	const imports = dirname(URI.file(snapshot));
	const metadata = dirname(imports);
	return basename(imports) === 'imports' && isSpecspliceMetadataDirectory(metadata) && isEqual(dirname(metadata), root)
		? metadata : URI.joinPath(root, specspliceMetadataNames[0]);
}

/** Keep existing journals and snapshots at their original paths. */
export async function resolveSpecspliceMetadataDirectory(files: IFileService, root: URI): Promise<URI> {
	const current = URI.joinPath(root, specspliceMetadataNames[0]);
	if (await files.exists(current)) { return current; }
	const legacy = URI.joinPath(root, specspliceMetadataNames[1]);
	return await files.exists(legacy) ? legacy : current;
}
