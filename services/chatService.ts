// chatService.js
import {ChatBody, newMessage} from "@/types/chat";
import {createParser, ParsedEvent, ReconnectInterval} from "eventsource-parser";
import {v4 as uuidv4} from 'uuid';
import {postToChatProxy} from "@/utils/app/chatProxy";

export interface MetaHandler {
    status: (meta: any) => void;
    mode: (mode: string) => void;
    state: (state: any) => void;
    shouldAbort: () => boolean;
}

// All chat traffic goes through the server-side proxy at /api/chat/proxy, which
// attaches the Cognito access token from the JWT cookie. The token is never
// exposed to client JS.
export async function killRequest(requestId: string) {
    const res = await postToChatProxy({body: {killSwitch: {requestId, value: true}}});

    return res.status === 200;
}

// A failed chat request normally carries a JSON body from our proxy, but a load balancer / WAF in front of
// the app can answer with an HTML page instead. Returns the parsed JSON object, or null when it isn't one.
export function parseErrorBody(raw: string): any | null {
    try {
        const parsed = JSON.parse(raw);
        return parsed !== null && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

export function nonJsonErrorMessage(status: number): string {
    if (status === 403) {
        return 'Request blocked (403) before it reached Amplify, most likely by a network firewall. ' +
            'Please try again. If it keeps happening, contact support.';
    }
    return `The server returned an unexpected response (${status}). Please try again in a minute.`;
}

export type ChatBodyStart =
    | {kind: 'stream'}
    | {kind: 'wait'}
    | {kind: 'error', error: string};

// When the backend fails after its response stream has opened, it writes a single JSON object such as
// {"error":"..."} into a response whose status is already 200. An event stream line starts with a field
// name or a colon, never with "{", so the first non-whitespace character tells the two apart. `text` is
// what has arrived so far and `complete` says whether that is the whole body. Only a complete body that
// parses to an object with an error field counts as an error; anything else is treated as a stream.
export function classifyChatBodyStart(text: string, complete: boolean): ChatBodyStart {
    const trimmed = text.trimStart();
    if (trimmed === '') return complete ? {kind: 'stream'} : {kind: 'wait'};
    if (trimmed[0] !== '{') return {kind: 'stream'};
    if (!complete) return {kind: 'wait'};

    const parsed = parseErrorBody(text);
    if (!parsed?.error) return {kind: 'stream'};
    const error = typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.error);
    return {kind: 'error', error};
}

// Bodies longer than this that start with "{" are passed on as a stream without waiting for the end.
const MAX_JSON_ERROR_PEEK = 64 * 1024;

// Reads the start of a 200 body until classifyChatBodyStart decides. Returns the backend's error text,
// or a stream that yields every chunk read so far followed by the rest of the original body.
async function peekChatBody(body: ReadableStream<Uint8Array>): Promise<{error: string} | {body: ReadableStream<Uint8Array>}> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    const chunks: Uint8Array[] = [];
    let text = '';

    try {
        while (text.length <= MAX_JSON_ERROR_PEEK) {
            const {value, done} = await reader.read();
            if (!done) {
                chunks.push(value);
                text += decoder.decode(value, {stream: true});
            } else {
                text += decoder.decode();
            }
            const start = classifyChatBodyStart(text, done);
            if (start.kind === 'error') return {error: start.error};
            if (start.kind === 'stream' || done) break;
        }
    } catch {
        // A failed read rejects again from the replay stream below, where the stream consumer handles it.
    }

    let next = 0;
    return {
        body: new ReadableStream<Uint8Array>({
            async pull(controller) {
                if (next < chunks.length) {
                    controller.enqueue(chunks[next++]);
                    return;
                }
                try {
                    const {value, done} = await reader.read();
                    if (done) controller.close();
                    else controller.enqueue(value);
                } catch (e) {
                    controller.error(e);
                }
            },
            cancel(reason) {
                return reader.cancel(reason);
            },
        }),
    };
}

// `endpoint` is an optional override (e.g. an assistant-defined uri); the proxy
// validates it against its allowlist. Pass the default chat endpoint or null to
// use the server-configured CHAT_ENDPOINT.
export async function sendChatRequestWithDocuments(endpoint: string | null, chatBody: ChatBody, abortSignal?: AbortSignal, metaHandler?: MetaHandler) {

    if (chatBody.response_format && chatBody.response_format.type === 'json_object') {
        if (!chatBody.messages.some(m => m.content.indexOf('json') > -1)) {
            chatBody.messages.push(newMessage({role: 'user', content: 'Please provide a json object as output.'}))
        }
    }

    const keysToExclude = ['messages', 'temperature', 'max_tokens', 'stream', 'dataSources', 'codeInterpreterRecordId'];
    const vendorProps = Object.fromEntries(
        Object.entries(chatBody).filter(([key, _]) => !keysToExclude.includes(key))
    );

    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    // Use the timzezone to get the user's local time
    const time = new Date().toLocaleString('en-US', {timeZone: timeZone});

    let requestBody: any = {
        model: chatBody.model.id,
        temperature: chatBody.temperature,
        max_tokens: chatBody.maxTokens || 2048,
        stream: true,
        dataSources: chatBody.dataSources || [],
        messages: [
            {
                role: 'system',
                content: chatBody.prompt,
            },
            ...chatBody.messages
        ],
        options: {
            conversationId: chatBody.conversationId || uuidv4(),
            // Determine the current timezone
            timeZone,
            time,
            requestId: uuidv4(),
            ...vendorProps
        }
    }

    // codeInterpreterRecordId must be a top-level field so the backend can
    // locate the correct AgentCore session without digging through options.
    if (chatBody.codeInterpreterRecordId) {
        requestBody.codeInterpreterRecordId = chatBody.codeInterpreterRecordId;
    }

    // console.log('sending chat request with dataSources', requestBody);

    // Encoded (gzip + base64) by postToChatProxy: the content here is often literal HTML/JS, which the WAF in
    // front of the app rejects as XSS (403) when it is sent as plain JSON.
    const res = await postToChatProxy({endpoint: endpoint || null, body: requestBody}, abortSignal);

    // @ts-ignore
    const functions = requestBody.options && requestBody.options.functions;

    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    if (res.status !== 200) {
        // The error may not be JSON: a load balancer / WAF in front of the app answers with an HTML page
        // (e.g. a 403 block), and res.json() on that throws "Unexpected token '<'" and hides the real status.
        const result = parseErrorBody(await res.text());
        let error = result === null
            ? nonJsonErrorMessage(res.status)
            : 'Error communicating with the server. Please try again in a minute.';
        if (result?.error) {
            error = result.error;
        } else if (result?.value) {
            error = decoder.decode(result.value);
        } else if (result?.statusText) {
            error = result.statusText;
        }
        if (typeof error !== 'string')  error = JSON.stringify(error);

        const blob = new Blob([error], {type: 'text/plain'});
        const stream = blob.stream();

        return new Response(stream, {
            status: res.status,
            statusText: res.statusText,
            headers: {
                'Content-Type': 'text/plain'
            }
        });
    }

    const peeked = res.body ? await peekChatBody(res.body) : {body: res.body};
    if ('error' in peeked) {
        // The backend's real status is lost once it has sent 200. Callers that check response.ok show the
        // body text and only fall back to the status when the body is empty, so 500 marks a generic server
        // error without the rate-limit (429) or unavailable (503) meanings some callers attach to other codes.
        return new Response(peeked.error, {
            status: 500,
            statusText: 'Internal Server Error',
            headers: {
                'Content-Type': 'text/plain'
            }
        });
    }
    const body = peeked.body;

    let nameDone = false;
    let first = true;

    const fnCallHandler = (controller: any, json: any) => {

        const base = json.choices[0].delta.function_call
        let text = "";

        if (base && base.name) {
            if (first) {
                text = "{\"name\":\"";
                first = false;
            }
            text += base.name;
        }
        if (base && base.arguments) {
            if (!nameDone) {
                text += "\", \"arguments\":";
                nameDone = true;
            }
            text += (base.arguments) ? base.arguments : "";
        }
        if (json.choices[0].finish_reason != null) {

            text += "}";

            const queue = encoder.encode(text);
            controller.enqueue(queue);

            console.log("Chat request completed",
                //current time
                new Date().toLocaleString('en-US', {timeZone: 'America/Chicago'}));

            controller.close();
            return;
        }

        const queue = encoder.encode(text);
        controller.enqueue(queue);

        first = false;
    }

    let sourceMapping = [];
    let lastSource: string | null = null;
    let outOfOrderMode = false;

    const stream = new ReadableStream({
        async start(controller) {
            const onParse = (event: ParsedEvent | ReconnectInterval) => {

                if(abortSignal?.aborted || metaHandler?.shouldAbort()){
                    controller.close();
                    return;
                }

                if (event.type === 'event') {

                    const data = event.data;

                    try {
                        const json = JSON.parse(data);

                        if (json.s && json.s === 'meta') {
                            //console.log("Meta Event:", json);
                            if (json.d && json.d.sources) {
                                sourceMapping = json.d.sources;
                            } else if (json.s && json.s === 'meta' && json.st) {
                                //console.log("Status Event:",json.st);
                                if (metaHandler) {
                                    metaHandler.status(json.st);
                                }
                            } else if (json.s && json.s === 'meta' && json.m === 'out_of_order') {
                                outOfOrderMode = true;
                                if (metaHandler) {
                                    metaHandler.mode('out_of_order');
                                }
                            } else if (json.s && json.s === 'meta' && json.state) {
                                if (metaHandler) {
                                    metaHandler.state(json.state);
                                }
                            } else if (json.s && json.s === 'meta' && json.stateReset) {
                                if (metaHandler) {
                                    metaHandler.state({});
                                }
                            }
                            return;
                        } else if (json.d) {

                            if (outOfOrderMode && typeof json.d === 'string') {
                                json.choices = [{delta: {content: data}}];
                                //console.log("Translated Event:",json);
                            } else if (typeof json.d === 'string') {
                                //console.log("Message Event:",json);
                                const prefix = lastSource != null && lastSource != json.s ? "\n\n" : "";
                                // Fake it right now for compatibility!
                                json.choices = [{delta: {content: prefix + json.d}}];
                                //console.log("Translated Event:",json);
                            } else if (json.d.tool_calls && json.d.tool_calls.length > 0) {
                                //console.log("Function Event:",json);
                                // Fake it right now for compatibility!
                                if (json.d.tool_calls[0].function) {
                                    json.choices = [{delta: {function_call: json.d.tool_calls[0].function}}];
                                }
                                //console.log("Translated Event:",json);
                            } else if (json.d.delta && json.d.delta.text) {
                                // Error/status message format: {delta: {text: "..."}}
                                json.choices = [{delta: {content: json.d.delta.text}}];
                            }

                            lastSource = json.s;
                        } else {
                            return;
                        }

                        if (functions) {
                            fnCallHandler(controller, json);
                        } else {
                            if (!json.choices?.[0]) return;

                            if (json.choices[0].finish_reason != null) {

                                console.log("Chat request completed",
                                    //current time
                                    new Date().toLocaleString('en-US', {timeZone: 'America/Chicago'}));

                                controller.close();
                                return;
                            }

                            const text = json.choices[0].delta?.content;
                            if (text == null) return;
                            const queue = encoder.encode(text);
                            controller.enqueue(queue);
                        }
                    } catch (e) {
                        // Apparent edge case required for Azure
                        if (data === "[DONE]") {
                            return;
                        } else {
                            controller.error(e);
                        }
                    }
                }
            };

            const parser = createParser(onParse);
            // @ts-ignore
            const reader = body.getReader();
            const decoder = new TextDecoder();

            let streamError = false;
            try {
                while (true) {
                    const {value: chunk, done} = await reader.read();
                    if (done) {
                        // Stream completed successfully. Flush any bytes the decoder is still holding.
                        const rest = decoder.decode();
                        if (rest) parser.feed(rest);
                        break;
                    }
                    // stream: true keeps a multi-byte character that is split across network chunks
                    // buffered until its remaining bytes arrive, instead of emitting U+FFFD.
                    parser.feed(decoder.decode(chunk, {stream: true}));
                }
            } catch (e) {
                console.error('Stream error:', e);
                console.error('Stream error details:', {
                    name: (e as any)?.name,
                    message: (e as any)?.message,
                    code: (e as any)?.code,
                    type: (e as any)?.type,
                    stack: (e as any)?.stack
                });
                streamError = true;
                controller.error(e);
            } finally {
                // Only cancel the reader if there was an error
                // Canceling on success causes ERR_HTTP2_PROTOCOL_ERROR
                if (streamError) {
                    try {
                        await reader.cancel();
                    } catch (cancelError) {
                        console.warn('Error canceling reader:', cancelError);
                    }
                }
                reader.releaseLock();
            }

            controller.close();
        },
    });


    return new Response(stream, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
    });


}
