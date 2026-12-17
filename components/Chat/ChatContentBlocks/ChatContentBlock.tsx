import {MemoizedReactMarkdown} from "@/components/Markdown/MemoizedReactMarkdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import {visit} from 'unist-util-visit';

// Sanitization schema: extends the safe default to allow the custom elements
// used by the chat renderer (math-display, math-inline for LaTeX), while
// blocking <script>, event handlers, javascript: hrefs, etc.
const chatSanitizeSchema = {
    ...defaultSchema,
    tagNames: [
        ...(defaultSchema.tagNames ?? []),
        'math-display',
        'math-inline',
    ],
    attributes: {
        ...defaultSchema.attributes,
        // Allow style attribute on any element (used by rehypeDarkModeStyles)
        '*': [...(defaultSchema.attributes?.['*'] ?? []), 'style', 'className', 'class'],
    },
};
import LatexBlock from "./LatexBlock";
import ExpansionComponent from "@/components/Chat/ExpansionComponent";
import {CodeBlock} from "@/components/Markdown/CodeBlock";
import {useStableCodeRenderer} from "@/components/Markdown/useStableCodeRenderer";
import {Conversation, Message} from "@/types/chat";
import Mermaid from "@/components/Chat/ChatContentBlocks/MermaidBlock";
import VegaVis from "@/components/Chat/ChatContentBlocks/VegaVisBlock";
import AssistantBlock from "@/components/Chat/ChatContentBlocks/AssistantBlock";
import {usePromptFinderService} from "@/hooks/usePromptFinderService";
import {parsePartialJson} from "@/utils/app/data";
import AutonomousBlock from "@/components/Chat/ChatContentBlocks/AutonomousBlock";
import {useContext, useEffect, useRef, useState, useMemo} from "react";
import {hasLatex, processLatex} from "./latexPreprocess";
import HomeContext from "@/components/Home/home.context";
import OpBlock from "@/components/Chat/ChatContentBlocks/OpBlock";
import ApiKeyBlock from "./ApiKeyBlock";
import { ApiDocBlock } from "./APIDocBlock";
import AutoArtifactsBlock from "./AutoArtifactBlock";
import AgentTableBlock from "./AgentTableBlock";
import AgentImageBlock from "./AgentImageBlock";
import AgentFileBlock from "./AgentFileBlock";
import DOMPurify from  "dompurify";
import React from "react";
import InvokeBlock from '@/components/Chat/ChatContentBlocks/InvokeBlock';
import { DateToggle } from "@/components/ReusableComponents/DateToggle";
import { MCPToolResultBlock } from "./MCPToolResultBlock";
import { JupyterNotebookBlock } from "./JupyterNotebookBlock";
import { initialRenderedContent, shouldRemountContent } from "./contentBlockRenderKey";
import { DocEditsBlock } from "@/components/NewUI/docs/DocEditsBlock";
import { DOC_EDITS_LANG } from "@/components/NewUI/docs/docEdits";
import { SHEET_EDITS_LANG } from "@/components/NewUI/docs/sheets/sheetEdits";
import { SLIDE_EDITS_LANG } from "@/components/NewUI/docs/slides/slideEdits";



interface Props {
    messageIsStreaming: boolean;
    messageIndex: number;
    message: Message;
    selectedConversation: Conversation|undefined;
    handleCustomLinkClick: (message:Message, href: string) => void,
}

// Rehype plugin to make inline styles dark-mode compatible
const rehypeDarkModeStyles = () => {
    return (tree: any) => {
        visit(tree, 'element', (node: any) => {
            if (node.properties && node.properties.style) {
                const style = node.properties.style;

                // Handle string styles (e.g., "background: white; color: black;")
                if (typeof style === 'string') {
                    // Remove hardcoded background colors and replace with class-based approach
                    const cleanedStyle = style
                        .replace(/background(-color)?:\s*white\s*;?/gi, '')
                        .replace(/background(-color)?:\s*#fff(fff)?\s*;?/gi, '')
                        .replace(/color:\s*black\s*;?/gi, '')
                        .replace(/color:\s*#000(000)?\s*;?/gi, '');

                    node.properties.style = cleanedStyle;

                    // Add dark-mode compatible class
                    if (!node.properties.className) {
                        node.properties.className = [];
                    }
                    if (typeof node.properties.className === 'string') {
                        node.properties.className = [node.properties.className];
                    }
                    node.properties.className.push('dark-mode-content');
                }
            }
        });
    };
};

const ChatContentBlock: React.FC<Props> = (
    {selectedConversation,
        message,
        messageIndex,
        messageIsStreaming,
        handleCustomLinkClick,
    }) => {

    const {
        state: {
            featureFlags,
            showPromptbar,
            showChatbar,
            selectedArtifacts
        },
    } = useContext(HomeContext);

    const {getOutputTransformers} = usePromptFinderService();
    const stabilizeCode = useStableCodeRenderer();

    const transformMessageContent = (conversation:Conversation, message:Message) => {
        try {
            const {transformer} = getOutputTransformers(conversation, message);
            return transformer(conversation, message, {parsePartialJson});
        }catch(e){
            console.log("Error transforming output.");
            console.log(e);
        }
        return message.content;
    }

    const transformedMessageContent = selectedConversation ?
        transformMessageContent(selectedConversation, message) :
        message.content;

    const isLast = messageIndex == (selectedConversation?.messages?.length ?? 0) - 1;

    // Debounced LaTeX processing to reduce jitter during streaming - only for LaTeX content
    const [debouncedContent, setDebouncedContent] = useState(transformedMessageContent);
    
    useEffect(() => {
        // If not streaming, not the last message, or no LaTeX detected, process immediately
        if (!messageIsStreaming || !isLast || !hasLatex(transformedMessageContent)) {
            setDebouncedContent(transformedMessageContent);
            return;
        }

        // For streaming messages with LaTeX, debounce the processing
        const timer = setTimeout(() => {
            setDebouncedContent(transformedMessageContent);
        }, 100); // 100ms debounce only for LaTeX content

        return () => clearTimeout(timer);
    }, [transformedMessageContent, messageIsStreaming, isLast]);

    // Re-renders caused by context changes reuse the result while the text is unchanged
    const finalContent = useMemo(() => processLatex(debouncedContent), [debouncedContent]);

    const promptbarRef = useRef(showPromptbar);

    useEffect(() => {
        promptbarRef.current = showPromptbar;
        setWindowInnerWidth(calcWidth())
    }, [showPromptbar]);

    const chatbarRef = useRef(showChatbar);

    useEffect(() => {
        chatbarRef.current = showChatbar;
        setWindowInnerWidth(calcWidth())
    }, [showChatbar]);


    const calcWidth = () => window.innerWidth - ((+promptbarRef.current + +chatbarRef.current) * 300);
    

    const [windowInnerWidth, setWindowInnerWidth] = useState<number>(calcWidth());

    useEffect(() => {
        const updateInnerWindow = () => setWindowInnerWidth(calcWidth());
        window.addEventListener('resize', updateInnerWindow);
        return () => window.removeEventListener('resize', updateInnerWindow);
        }, []);
 
  // Add local state to trigger re-render but use more stable key
  const [renderKey, setRenderKey] = useState(0);
  const [lastRenderContent, setLastRenderContent] = useState(() => initialRenderedContent(finalContent, messageIsStreaming));

  useEffect(() => {
      const handleReRenderEvent = () => {
          setRenderKey(prev => prev + 1);
      };

      // Listen for the custom event 'triggerChatReRender'
      window.addEventListener('triggerChatReRender', handleReRenderEvent);
      return () => {
          window.removeEventListener('triggerChatReRender', handleReRenderEvent);
      };
  }, []);

  // Only update render key when content significantly changes (not during streaming jitter)
  useEffect(() => {
      if (shouldRemountContent(finalContent, messageIsStreaming, lastRenderContent)) {
          setLastRenderContent(finalContent);
          setRenderKey(prev => prev + 1);
      }
  }, [finalContent, messageIsStreaming, lastRenderContent]);

//   console.log(transformedMessageContent)
  
    return (
    <div className="chatContentBlock overflow-x-auto" 
         id="chatContentBlock"
         style={{maxWidth: windowInnerWidth, marginRight: (selectedArtifacts?.length ?? 0) > 0 ? '14%' : '0%'}}
         data-message-index={messageIndex}
         data-original-content={transformedMessageContent}>
    <MemoizedReactMarkdown
    key={renderKey}
    className="prose dark:prose-invert flex-1 max-w-none w-full"
    remarkPlugins={[remarkGfm]}
    // @ts-ignore
    rehypePlugins={[rehypeRaw, [rehypeSanitize, chatSanitizeSchema], rehypeDarkModeStyles]}
    //onMouseUp={handleTextHighlight}
    components={stabilizeCode({
        // @ts-ignore
        Mermaid,
        // Math components for LaTeX rendering
        'math-display': ({children}: {children: React.ReactNode}) => (
            <LatexBlock math={String(children)} displayMode={true} />
        ),
        'math-inline': ({children}: {children: React.ReactNode}) => (
            <LatexBlock math={String(children)} displayMode={false} />
        ),
        a({href, title, children, ...props}) {
            if (href && !href.startsWith("javascript:")) {

                switch (true) {
                    case href.startsWith("#"):
                        return (
                            <button
                                onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    handleCustomLinkClick(message, href || "#");
                                }}
                                className={`dark:text-white hover:text-neutral-500 dark:hover:text-neutral-200 cursor-pointer underline`}
                            >
                                {children}
                            </button>
                        );
                        
                    case href.startsWith('http://') || href.startsWith('https://'):
                        const safeHref = href ? DOMPurify.sanitize(href) : '';
                        // should create a whitelist 
                        return (
                            <a
                                className="text-[#5495ff]"
                                href={safeHref}
                                target="_blank"
                                rel="noopener noreferrer" // prevent tabnabbing attack
                            >
                                {children}
                            </a>
                        );

                    case href.startsWith('mailto:'):
                        return (
                            <a  href={href}>
                                {children}
                            </a>
                        );
                    default:
                        return <>{children}</>;
                }
            } else {
                return <>{children}</>;
            }
        },

        code({node, inline, className, children, ...props}) {
            if (children.length) {
                if (children[0] == '▍') {
                    return <span className="animate-pulse cursor-default mt-1">▍</span>
                }

                children[0] = (children[0] as string).replace("`▍`", "▍")
            }

            // Handle inline clickable dates
            if (inline) {
                const content = String(children);
                if (content.startsWith('clickableDate:')) {
                    const dateString = content.replace('clickableDate:', '');
                    // console.log('DateToggle rendering for:', dateString); // Debug log
                    return <DateToggle dateString={dateString} />;
                }
            }

            let match = /language-(\w+)/.exec(className || '');

            if (!inline && match && match[1]) {

                switch (match[1]) {
                    case 'mermaid':
                        return (<Mermaid chart={String(children)} currentMessage={messageIndex == (selectedConversation?.messages?.length ?? 0) - 1 }/>);
                    
                    case 'apiResult':
                        return (<ExpansionComponent title={"Result"} content={String(children)}/>)
                    case 'auto':
                        if (selectedConversation && featureFlags.automation) {
                            return (
                                <AutonomousBlock
                                    message={message}
                                    conversation={selectedConversation}
                                    onStart={(id, action) => {}}
                                    onEnd={(id, action) => {}}
                                    id={message.id}
                                    isLast={isLast}
                                    action={String(children)}
                                    ready={!messageIsStreaming}
                                />
                            );
                        }
                        break;
                    case 'invoke':
                        if (selectedConversation && featureFlags.assistantApis) {
                            return (
                                <InvokeBlock
                                    message={message}
                                    conversation={selectedConversation}
                                    onStart={(id, action) => { }}
                                    onEnd={(id, action) => { }}
                                    id={message.id}
                                    isLast={isLast}
                                    action={String(children)}
                                    ready={!messageIsStreaming}
                                />
                            );
                        }
                        break;
                    case 'op':
                        if (selectedConversation) {
                            return (<OpBlock message={message} definition={String(children)} />
                            );
                        }
                        break;
                    case 'autoArtifacts':
                        // Always render — not gated on featureFlags.artifacts.
                        // AutoArtifactsBlock renders the card directly (for both live and
                        // history), so it never shows as a raw code block regardless of when
                        // featureFlags loads.  Generation is still guarded inside the component
                        // (message.data.artifactStatus check) so history never re-triggers.
                        return (<AutoArtifactsBlock content={String(children)} ready={!messageIsStreaming} message={message}/>);
                    case DOC_EDITS_LANG:
                        // Edits the AI proposes for the doc open next to the chat. Always
                        // rendered as a card (the card itself says if the editor is off),
                        // so the JSON never flashes as a raw code block.
                        return (<DocEditsBlock content={String(children)} ready={!messageIsStreaming} />);
                    case SHEET_EDITS_LANG:
                        // The same card for cell edits to a spreadsheet open next to the chat.
                        return (<DocEditsBlock kind="xlsx" content={String(children)} ready={!messageIsStreaming} />);
                    case SLIDE_EDITS_LANG:
                        // And for slide edits to a presentation open next to the chat.
                        return (<DocEditsBlock kind="pptx" content={String(children)} ready={!messageIsStreaming} />);
                    case 'assistant':
                        return (<AssistantBlock definition={String(children)}/>);
                    case 'toggle':
                        return (<ExpansionComponent content={String(children)} title={"Source"}/>);

                    case 'APIkey':
                        return (<ApiKeyBlock content={String(children)}/>);

                    case 'APIdoc':
                        return (<ApiDocBlock content={String(children)}/>);
                        
                    case 'agent_table':
                        return (<AgentTableBlock filePath={String(children).trim()} message={message} />);
                        
                    case 'agent_image':
                        return (<AgentImageBlock filePath={String(children).trim()} message={message} />);
                        
                    case 'agent':
                        return (<AgentFileBlock filePath={String(children).trim()} message={message} />);

                    case 'mcp_result':
                        if (featureFlags.mcp) {
                            try {
                                const mcpData = JSON.parse(String(children));
                                return (<MCPToolResultBlock result={mcpData} />);
                            } catch (e) {
                                return (<ExpansionComponent title={"MCP Tool Result"} content={String(children)}/>);
                            }
                        }
                        break;

                    case 'jupyter':
                    case 'jupyter_notebook':
                        if (featureFlags.mcp) {
                            try {
                                const notebookData = JSON.parse(String(children));
                                return (<JupyterNotebookBlock cells={notebookData.cells || []} title={notebookData.title} />);
                            } catch (e) {
                                return (<ExpansionComponent title={"Jupyter Notebook"} content={String(children)}/>);
                            }
                        }
                        break;

                    case 'integrationsDialog':
                        if (featureFlags.integrations) {
                            return (
                                <button
                                    onClick={() => window.dispatchEvent(new Event('openIntegrationsDialog'))}
                                    className={`w-full px-12 py-2 text-white bg-blue-500 rounded hover:bg-green-600`}
                                >
                                    Click to setup service connections
                                </button>)
                        }
                        break;

                    default:
                        if (match[1].toLowerCase() === 'vega' || match[1].toLowerCase() === 'vegalite') {
                            //console.log("mermaid")
                            return (<VegaVis chart={String(children)} currentMessage={messageIndex == (selectedConversation?.messages?.length ?? 0) - 1} />);
                        }
                        break;
                }
                
            }


            return !inline ? (
                <CodeBlock
                    language={(match && match[1]) || ''}
                    value={String(children).replace(/\n$/, '')}
                    {...props}
                />
            ) : (
                <code className={className} {...props}>
                    {children}
                </code>
            );
        },
        table({children}) {
            return (
                <div style={{ overflowX: 'auto'}}>
                    <table className="w-full border-collapse border border-black px-3 py-1 dark:border-white">
                        {children}
                    </table>
                </div>
            );
        },
        th({children}) {
            return (
                <th className="break-words border border-black bg-gray-500 px-3 py-1 text-white dark:border-white">
                    {children}
                </th>
            );
        },
        td({children}) {

            return (
                <td className="break-words border border-black px-3 py-1 dark:border-white">
                    {children}
                </td>
            );
        },
    })}
>
    {`${finalContent}${
        messageIsStreaming && !document.querySelector('.highlight-pulse') && 
        messageIndex == (selectedConversation?.messages?.length ?? 0) - 1 ? '`▍`' : ''
    }`}
</MemoizedReactMarkdown>
</div>);
};

export default ChatContentBlock;