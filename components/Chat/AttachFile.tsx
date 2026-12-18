import { IconPlus } from '@tabler/icons-react';
import { FC, useContext, useState } from 'react';
import { getDocument, PDFDocumentProxy, Util } from './JsPDF'
import * as pdfjs from './JsPDF'
import readXlsxFile from 'read-excel-file'
import mammoth from "mammoth";
import { useTranslation } from 'next-i18next';
import { v4 as uuidv4 } from 'uuid';
import { AttachedDocument, AttachedDocumentMetadata } from '@/types/attacheddocument';
import { addFile, checkContentReady, deleteFile } from "@/services/fileService";
import { getMimeTypeFromExtension } from '@/utils/app/fileTypeTranslations';
import HomeContext from "@/components/Home/home.context";
import React from 'react';
import { processInputFiles } from '@/utils/fileHandler';
import { ConfirmModal } from '../ReusableComponents/ConfirmModal';
import { extractSensitivityLabel } from '@/utils/app/files';
import { VIDEO_FILE_TYPES } from '@/utils/app/const';

const UPLOAD_ERROR_EVENT = 'amplify:upload-error';

interface Props {
    onAttach: (data: AttachedDocument) => void;
    onUploadProgress?: (data: AttachedDocument, progress: number) => void;
    onSetKey?: (data: AttachedDocument, key: string) => void;
    onSetMetadata?: (data: AttachedDocument, metadata: any) => void;
    onSetAbortController?: (data: AttachedDocument, abortController: AbortController) => void;
    id: string;
    disallowedFileExtensions?: string[];
    allowedFileExtensions?: string[];
    groupId?: string;
    // RAG at upload is opt-in: assistant knowledge-base uploads pass `false`; omitting it
    // (chat uploads) means the file is never RAG'd.
    disableRag?: boolean;
    className?: string;
    props?: any;
}


const cleanUpFile = async (key: string) => {
    const result = await deleteFile(key);
    console.log("Delete file result", result);
}

export const handleFile = async (file: any,
    onAttach: any,
    onUploadProgress: any,
    onSetKey: any,
    onSetMetadata: any,
    onSetAbortController: any,
    uploadDocuments: boolean,
    //   extractDocumentsLocally:boolean,
    groupId: string | undefined,
    ragEnabled: boolean,
    props: any = {},
    tags: string[] = [],
    onSensitivityBlock?: (fileName: string, labelName: string) => void,
    // Called when the file will never become usable (upload threw, backend processing failed,
    // or the file was blocked). `doc` is undefined if the failure happened before the document
    // was attached. Callers that render a per-attachment state use this to show a persistent
    // failure + retry instead of leaving the attachment looking like it is still uploading.
    onUploadFailed?: (doc: AttachedDocument | undefined, message: string) => void,
    // Called once the S3 PUT has finished and the backend is processing the file (text extraction,
    // image resize); readiness is still only signalled by onUploadProgress(100). Lets callers show
    // "Processing" instead of a bar stuck at 95%.
    onUploadStage?: (doc: AttachedDocument, stage: 'processing') => void
) => {

    try {
        // SECURITY CHECK: Extract and check Microsoft Information Protection (MIP) sensitivity label
        // This checks Office files (.docx, .xlsx, .pptx) for embedded sensitivity labels
        // and blocks Level 4 (Critical/Confidential) files from being uploaded
        const sensitivityInfo = await extractSensitivityLabel(file);

        if (sensitivityInfo) {
            console.log(`[SENSITIVITY CHECK] File "${file.name}" has sensitivity level ${sensitivityInfo.level}: ${sensitivityInfo.labelName}`);

            if (sensitivityInfo.level === 4) {
                console.warn(`[SENSITIVITY CHECK] 🚫 BLOCKED Level 4 file upload attempt: ${file.name}`);

                // Use callback if provided, otherwise fall back to alert
                if (onSensitivityBlock) {
                    onSensitivityBlock(file.name, sensitivityInfo.labelName);
                } else {
                    alert(
                        `can not upload "${file.name}"\n\n` +
                        `This file is marked as "${sensitivityInfo.labelName}" and contains sensitive data that should not be uploaded to Amplify.\n\n` +
                        `Level 4 (Critical/Confidential) files are restricted for security compliance.`
                    );
                }
                onUploadFailed?.(undefined, `${file.name} is marked "${sensitivityInfo.labelName}" and can't be uploaded.`);
                return; // Exit immediately - do not upload
            }
        }

        let type: string = file.type;
        const extension = file.name.split('.').pop()?.toLowerCase();

        console.log(`[FILE UPLOAD DEBUG] Initial file.type: "${file.type}", extension: "${extension}", fileName: "${file.name}"`);

        // If no type is detected, try to infer it from the file extension
        if (!type) {
            type = getMimeTypeFromExtension(extension || '');
            console.log(`[FILE UPLOAD DEBUG] Inferred type from extension: "${type}"`);
        }

        let size = file.size;
        const fileName = file.name.replace(/[_\s]+/g, '_');;

        // Extract video duration using browser's native HTMLVideoElement (no extra libs needed)
        let videoDurationSeconds: number | undefined = undefined;
        if (VIDEO_FILE_TYPES.includes(type)) {
            try {
                const objectUrl = URL.createObjectURL(file);
                const videoEl = window.document.createElement('video');
                videoEl.preload = 'metadata';
                videoDurationSeconds = await new Promise<number>((resolve) => {
                    videoEl.onloadedmetadata = () => {
                        resolve(isFinite(videoEl.duration) ? videoEl.duration : 0);
                        URL.revokeObjectURL(objectUrl);
                    };
                    videoEl.onerror = () => { resolve(0); URL.revokeObjectURL(objectUrl); };
                    videoEl.src = objectUrl;
                });
                console.log(`[VIDEO DURATION] Extracted duration: ${videoDurationSeconds}s for ${fileName}`);
            } catch (e) {
                console.warn('[VIDEO DURATION] Failed to extract video duration:', e);
                videoDurationSeconds = 0;
            }
        }

        const dataProps = videoDurationSeconds !== undefined
            ? { ...props, durationSeconds: videoDurationSeconds }
            : props;

        let document: AttachedDocument = { id: uuidv4(), name: fileName, type: type, raw: "", data: dataProps, size, groupId };
        console.log(`document.type: "${document.type}"`);
        console.log("document", document);
        console.log("file", file);

        // not in use
        // const enforceMaxFileSize = false;
        // if(extractDocumentsLocally && (size < 524289 || !enforceMaxFileSize)){
        //     // @ts-ignore
        //     let handler = handlersByType[type] || handlersByType['*'];
        //     document = await handler(file);
        // }
        // else if(extractDocumentsLocally && !uploadDocuments) {
        //     alert("This file is too large to send in a prompt.");
        //     return;
        // }

        if (Array.isArray(document)) {
            document.forEach(
                (doc) => onAttach(doc)
            )
        } else {
            onAttach(document);
        }
        let docKey = null;
        let cleanupPerformed = false;

        const safeCleanUp = async (key: string) => {
            if (!cleanupPerformed && key) {
                cleanupPerformed = true;
                console.log("Cleaning up file", key);
                await cleanUpFile(key);
            }
        };

        if (uploadDocuments) {
            try {
                const { key, response, statusUrl, metadataUrl, contentUrl, abortController } = await addFile(document, file,
                    (progress: number) => {
                        if (onUploadProgress && progress < 95) {
                            onUploadProgress(document, progress);
                        }
                        else if (onUploadProgress && progress >= 95) {
                            onUploadProgress(document, 95);
                        }
                    }, ragEnabled, tags);
                console.log('[UPLOAD DEBUG] addFile returned - key:', key, 'metadataUrl:', metadataUrl, 'statusUrl:', statusUrl);
                docKey = key;
                if (onSetAbortController) onSetAbortController(document, () => {
                    abortController?.abort()
                    // Only set cleanup timeout if not already aborted
                    if (!abortController?.signal?.aborted) {
                        console.log("Deleting file from server in 45 seconds", key);
                        setTimeout(async () => {
                            safeCleanUp(key);
                        }, 45000);
                    }
                });

                if (onSetKey) {
                    document.key = key;
                    onSetKey(document, key);
                }

                console.log('[UPLOAD DEBUG] Waiting for S3 upload response...');
                const uploadStartedAt = Date.now();
                await response;
                const uploadMs = Date.now() - uploadStartedAt;
                onUploadStage?.(document, 'processing');
                console.log('[UPLOAD DEBUG] S3 upload complete. Polling metadataUrl:', metadataUrl);
                const processingStartedAt = Date.now();
                const readyStatus = await checkContentReady(metadataUrl, 120, abortController);
                // Separates upload time from backend processing time (what the user waits on).
                console.info(`[UPLOAD TIMING] type=${type} bytes=${size} putMs=${uploadMs} processingMs=${Date.now() - processingStartedAt}`);

                if (readyStatus && readyStatus.success) {

                    if (readyStatus.metadata) {
                        // console.log("metadata", readyStatus.metadata);
                        document.metadata = readyStatus.metadata as AttachedDocumentMetadata;

                        // Check if document.metadata exists and has the key "totalItems"
                        if (document.metadata) {
                            if (!document.metadata.isImage && !(document.metadata as any).isVideo && (!(document.metadata.totalItems) || document.metadata.totalItems < 1)) {
                                alert("I was unable to extract any text from the provided document. If this is a PDF, please OCR the PDF before uploading it.");
                            }
                        }

                        if (onSetMetadata) onSetMetadata(document, readyStatus.metadata);
                    }

                    onUploadProgress(document, 100);
                } else if (!abortController?.signal?.aborted) {
                    if (onUploadFailed) onUploadFailed(document, 'Upload failed. Tap Retry.');
                    else alert("Upload failed");
                    safeCleanUp(key);
                }
            }
            catch (e) {
                console.error('[UPLOAD DEBUG] Error in upload flow:', e);
                // @ts-ignore
                if (e.message !== 'Abort') {
                    window.dispatchEvent(new CustomEvent(UPLOAD_ERROR_EVENT, {
                        detail: { message: 'Upload file aborted' },
                    }));
                    onUploadFailed?.(document, 'Upload failed. Tap Retry.');
                    if (docKey) safeCleanUp(docKey);
                }
            }
        } else {
            onUploadProgress(document, 100);
        }

        // Process the document...
        //alert("Processed: "+ document.type +" : dataType? " + (typeof document.data) + " hasRaw? "+ (document.raw != null));

    } catch (error) {
        console.error("Failed to handle file:", error);
        onUploadFailed?.(undefined, 'Could not process this file.');
    }
}

export const AttachFile: FC<Props> = ({ id, onAttach, onUploadProgress, onSetMetadata, onSetKey, onSetAbortController, allowedFileExtensions, disallowedFileExtensions, groupId, disableRag, className = "", props = {} }) => {
    const { t } = useTranslation('sidebar');

    const { state: { featureFlags, statsService } } = useContext(HomeContext);

    const uploadDocuments = featureFlags.uploadDocuments;

    // State for sensitivity block modal
    const [blockedFile, setBlockedFile] = useState<{ fileName: string; labelName: string } | null>(null);
    const [uploadError, setUploadError] = useState<string | null>(null);

    React.useEffect(() => {
        const handleUploadError = (event: Event) => {
            const message = (event as CustomEvent<{ message?: string }>).detail?.message;
            if (message) setUploadError(message);
        };
        window.addEventListener(UPLOAD_ERROR_EVENT, handleUploadError);
        return () => window.removeEventListener(UPLOAD_ERROR_EVENT, handleUploadError);
    }, []);

    const handleSensitivityBlock = (fileName: string, labelName: string) => {
        setBlockedFile({ fileName, labelName });
    };

    return (
        <>
            <input
                id={id}
                className="sr-only"
                tabIndex={-1}
                type="file"
                aria-label="Attach file"
                accept="*"
                multiple
                onChange={(e) => {
                    if (!e.target.files?.length) return;

                    // Changed to handle multiple files
                    const files = Array.from(e.target.files);

                    // Process files using centralized file processor
                    processInputFiles(files, {
                        disallowedExtensions: disallowedFileExtensions,
                        allowedExtensions: allowedFileExtensions,
                        onAttach,
                        onUploadProgress: onUploadProgress ?? (() => { }),
                        onSetKey: onSetKey ?? (() => { }),
                        onSetMetadata: onSetMetadata ?? (() => { }),
                        onSetAbortController: onSetAbortController ?? (() => { }),
                        onSensitivityBlock: handleSensitivityBlock,
                        statsService,
                        featureFlags,
                        uploadDocuments,
                        groupId,
                        disableRag,
                        props
                    });

                    e.target.value = ''; // Clear the input after files are handled
                }}
            />

            <button
                className={`${className} left-2 rounded-sm p-1 text-neutral-800 opacity-60 hover:bg-neutral-200 hover:text-neutral-900 dark:bg-opacity-50 dark:text-neutral-100 dark:hover:text-neutral-200`}
                id="uploadFile"
                onClick={() => {
                    const importFile = document.querySelector('#' + id) as HTMLInputElement;
                    if (importFile) {
                        importFile.click();
                    }
                }}
                onKeyDown={(e) => { }}
                title="Upload File"
            >
                <IconPlus size={20} />
            </button>

            {/* Sensitivity Block Modal */}
            {uploadError && (
                <ConfirmModal
                    title="Upload failed"
                    message={uploadError}
                    confirmLabel="OK"
                    onConfirm={() => setUploadError(null)}
                    width={450}
                    height={220}
                />
            )}

            {blockedFile && (
                <ConfirmModal
                    title="🔒 Sensitive File Detected"
                    message={
                        <div className="space-y-3">
                            <p className="font-medium text-gray-900 dark:text-white">
                                <span className="font-semibold">{blockedFile.fileName}</span> can not be uploaded.
                            </p>
                            <p className="text-sm text-gray-700 dark:text-gray-300">
                                This file is marked as <span className="font-semibold text-red-600 dark:text-red-400">&quot;{blockedFile.labelName}&quot;</span> and contains sensitive data that should not be uploaded to Amplify.
                            </p>
                            <p className="text-sm text-gray-600 dark:text-gray-400">
                                Level 4 (Critical/Confidential) files are restricted for security compliance.
                            </p>
                        </div>
                    }
                    confirmLabel="Understood"
                    onConfirm={() => setBlockedFile(null)}
                    width={500}
                    height={280}
                />
            )}
        </>
    );
};





// document contents are extracted in backend, this is currently not in use:


// const handleAsZip = (file: File): Promise<any[]> => {
//     return new Promise((resolve, reject) => {
//         const reader = new FileReader();
//         reader.onload = async (e) => {
//             if (e.target?.result) {
//                 try {
//                     const zip = new JSZip();
//                     // @ts-ignore
//                     const contents = await zip.loadAsync(e.target.result);
//                     const extractedFilesPromises: any[] = [];

//                     contents.forEach(async (relativePath, zipEntry) => {

//                         console.log("zipEntry", zipEntry);

//                         if (!zipEntry.dir) {
//                             extractedFilesPromises.push(
//                                 zipEntry.async('blob').then((blobContent) => {
//                                     if (blobContent) {
//                                         const file = new File([blobContent], relativePath);
//                                         // @ts-ignore
//                                         const handler = handlersByType[file.type] || handlersByType['*'];

//                                         // @ts-ignore
//                                         console.log(`${file.name}:${file.type}:${handler != null}`)

//                                         return handler ? handler(file) : undefined;
//                                     }
//                                 })
//                             );
//                         }
//                     });

//                     const extractedFiles = await Promise.all(extractedFilesPromises);

//                     console.log("extractedFiles", extractedFiles);

//                     resolve(extractedFiles);

//                 } catch (e) {
//                     reject(new Error("Failed to extract zip file."));
//                 }
//             } else {
//                 reject(new Error("Failed to read the file."));
//             }
//         };

//         reader.onerror = (e) => {
//             reject(new Error("Failed to read the file."));
//         };

//         reader.readAsArrayBuffer(file);
//     });
// };



// const handlePdf = (file:any):Promise<AttachedDocument> => {
//     return new Promise((resolve, reject) => {
//     if (file.type === "application/pdf") {
//         const reader = new FileReader();
//         reader.onload = async (e) => {
//             if (typeof e.target?.result === "string") {
//                 pdfjs.GlobalWorkerOptions.workerSrc =
//                     '//cdnjs.cloudflare.com/ajax/libs/pdf.js/3.10.111/pdf.worker.min.js';

//                 let loadingTask = getDocument(e.target.result);
//                 loadingTask.promise.then(async function(pdf: { numPages: number; getPage: (arg0: number) => any; }) {
//                     // fetches data from each page
//                     let allText = "";
//                     let pages = [];
//                     for (let i = 1; i <= pdf.numPages; i++) {
//                         let text = '';
//                         let page = await pdf.getPage(i);
//                         let data = await page.getTextContent();
//                         // @ts-ignore
//                         let strings = data.items.map(item => item.str);
//                         text += strings.join(' ');
//                         pages.push(text);
//                         allText += text;
//                     }

//                     resolve({id:uuidv4(), name:file.name, type:file.type, raw:allText, data:pages});
//                 }).catch((error: any) => {
//                     reject(error);
//                 });
//             }
//         };
//         reader.onerror = reject;
//         reader.readAsDataURL(file);
//     } else {
//         reject(new Error("Unsupported file type. Please upload a PDF file."));
//     }});
// }


// const handleAsDocx = (file:any) => {
//     return new Promise((resolve, reject) => {
//         const reader = new FileReader();
//         reader.onload = function(event) {
//             const arrayBuffer = event.target?.result;
//             if(arrayBuffer) {
//                 // @ts-ignore
//                 mammoth.extractRawText({arrayBuffer: arrayBuffer})
//                     .then(function (result) {
//                         const data = {id:uuidv4(), name:file.name, type:file.type, raw:result.value, data:result.value}
//                         resolve(data); // The raw text
//                     });
//             }
//         };

//         reader.readAsArrayBuffer(file);
//     });
// }


// const handleAsText = (processor:any, file: any):Promise<AttachedDocument> => {
//     return new Promise((resolve, reject) => {
//         const reader = new FileReader();
//         reader.onload = (e) => {
//             let result = (e.target?.result as string);
//             let data = (processor) ? processor(result) : result;

//             resolve({id:uuidv4(), name:file.name, type:file.type, raw:result, data:data});
//         };
//         reader.onerror = (e) => {
//             reject(new Error("Failed to read the file."));
//         };
//         reader.readAsText(file);
//     });
// }


// const handlersByType = {
//     "application/zip": handleAsZip,
//     "application/pdf":handlePdf,
//     "application/vnd.openxmlformats-officedocument.wordprocessingml.document":handleAsDocx,
//     "application/json":(file:any)=>{return handleAsText(JSON.parse, file)},
//     "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":(file:any)=>{
//         console.log("Read excel");
//       return readXlsxFile(file).then((value)=>{
//          console.log("Rows:"+value.length);
//          return {name:file.name, type:file.type, raw:value, data:value};
//       });
//     },
//     "*":(file:any)=>{return handleAsText(null, file)}
// }
