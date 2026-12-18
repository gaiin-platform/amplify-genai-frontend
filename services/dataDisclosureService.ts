import { doRequestOp } from "./doRequestOp";

const URL_PATH = "/data-disclosure";
const SERVICE_NAME = "dataDisclosure";

export const checkDataDisclosureDecision = async () => {
    const op = {
        method: 'GET',
        path: URL_PATH,
        op: '/check',
        service: SERVICE_NAME
    };
    return await doRequestOp(op);
}

export const saveDataDisclosureDecision = async (acceptedDataDisclosure: boolean) => {
    const op = {
        data: { acceptedDataDisclosure: acceptedDataDisclosure },
        method: 'POST',
        path: URL_PATH,
        op: '/save',
        service: SERVICE_NAME
    };
    return await doRequestOp(op);
}

export const getLatestDataDisclosure = async () => {
    const op = {
        method: 'GET',
        path: URL_PATH,
        op: "/latest",
        service: SERVICE_NAME
    };
    return await doRequestOp(op);
}

export const uploadDataDisclosure = async (data: any) => {
    const op = {
        data: data,
        method: 'POST',
        path: URL_PATH,
        op: '/upload',
        service: SERVICE_NAME
    };
    return await doRequestOp(op);
}

export interface DataDisclosureContent {
    url: string | null;
    html: string | null;
}

export interface DataDisclosureStatus {
    accepted: boolean;
    /** The latest agreement; only fetched when the user has not accepted. */
    disclosure: DataDisclosureContent | null;
}

/** Whether the user accepted the latest agreement and, if not, the agreement to show. Throws on failure. */
export const fetchDataDisclosureStatus = async (): Promise<DataDisclosureStatus> => {
    const decision = await checkDataDisclosureDecision();
    const accepted = !!JSON.parse(decision.body).acceptedDataDisclosure;
    if (accepted) return { accepted, disclosure: null };
    const latest = JSON.parse((await getLatestDataDisclosure()).body);
    return { accepted, disclosure: { url: latest.pdf_pre_signed_url ?? null, html: latest.html_content ?? null } };
};

/** Records acceptance; resolves true only when the save succeeded. */
export const acceptDataDisclosure = async (): Promise<boolean> => {
    try {
        const result: any = await saveDataDisclosureDecision(true);
        if (!result || result.success === false) return false;
        return result.statusCode === undefined || result.statusCode < 300;
    } catch {
        return false;
    }
};
