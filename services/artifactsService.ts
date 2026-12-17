import { doRequestOp } from "./doRequestOp";

const URL_PATH = "/artifacts";
const SERVICE_NAME = "artifacts";

/** `owner` reads a version someone shared live with you (see shareArtifactAccess). */
export const getArtifact = async (artifactKey: string, owner?: string) => {
    const op = {
        method: 'GET',
        path: URL_PATH,
        op: "/get",
        queryParams: { "artifact_id": artifactKey, ...(owner ? { owner } : {}) },
        service: SERVICE_NAME
    };
    return await doRequestOp(op);
}

/**
 * Word, Excel and PowerPoint files are artifacts too, but the list holds only a pointer
 * entry for each (key "doc/{docId}"); they open in the doc editor through docsService.
 * Everything that reads this list expects chat artifacts, so those entries are left out.
 */
export const isDocArtifactEntry = (entry: any): boolean =>
    typeof entry?.key === 'string' && entry.key.startsWith('doc/');

export const getAllArtifacts = async () => {
    const op = {
        method: 'GET',
        path: URL_PATH,
        op: "/get_all",
        service: SERVICE_NAME
    };
    const result = await doRequestOp(op);
    if (result?.success && Array.isArray(result.data)) {
        return { ...result, data: result.data.filter((entry: any) => !isDocArtifactEntry(entry)) };
    }
    return result;
}

export const deleteArtifact = async (artifactKey: string) => {
    const op = {
        method: 'DELETE',
        path: URL_PATH,
        op: "/delete",
        queryParams: { "artifact_id": artifactKey },
        service: SERVICE_NAME
    };
    const result = await doRequestOp(op);
    return result.success;
}

export const saveArtifact = async (artifactData: any) => {
    const op = {
        method: 'POST',
        path: URL_PATH,
        op: "/save",
        data: { artifact: artifactData },
        service: SERVICE_NAME
    };
    return await doRequestOp(op);
}

export const shareArtifact = async (artifactData: any, emailList: string[]) => {
    const op = {
        method: 'POST',
        path: URL_PATH,
        op: "/share",
        data: {
            artifact: artifactData,
            shareWith: emailList
        },
        service: SERVICE_NAME
    };
    return await doRequestOp(op);
}

/**
 * Live sharing: recipients get read access to the whole artifact (every version, now
 * and future) until the owner removes it. `keys` are the artifact's version keys.
 */
export const shareArtifactAccess = async (keys: string[], shareWith: string[], message: string, lineageId?: string) => {
    const op = {
        method: 'POST',
        path: URL_PATH,
        op: "/share_access",
        // lineageId: the chat's artifact id, stamped on versions saved before lineages existed
        data: { keys, shareWith, message, ...(lineageId ? { lineageId } : {}) },
        service: SERVICE_NAME
    };
    return await doRequestOp(op);
}

export type ArtifactAccessEntry = { user: string; sharedAt?: string; message?: string };

export const getArtifactAccess = async (lineageId: string) => {
    const op = {
        method: 'GET',
        path: URL_PATH,
        op: "/access",
        queryParams: { "lineage": lineageId },
        service: SERVICE_NAME
    };
    return await doRequestOp(op);
}

export const revokeArtifactAccess = async (lineageId: string, users: string[]) => {
    const op = {
        method: 'POST',
        path: URL_PATH,
        op: "/revoke_access",
        data: { lineageId, users },
        service: SERVICE_NAME
    };
    return await doRequestOp(op);
}

/** A recipient removes something shared with them from their own Library. */
export const removeSharedArtifact = async (owner: string, lineageId: string) => {
    const op = {
        method: 'POST',
        path: URL_PATH,
        op: "/remove_shared",
        data: { owner, lineageId },
        service: SERVICE_NAME
    };
    return await doRequestOp(op);
}
