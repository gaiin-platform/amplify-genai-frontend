import { useEffect, useState, useContext, useRef } from "react";
import HomeContext from "@/components/Home/home.context";
import { useSession } from "next-auth/react";
import Loader from "@/components/Loader/Loader";
import cloneDeep from 'lodash/cloneDeep';
import {throttle} from '@/utils/data/throttle';

import {
    IconCheck,
    IconCopy,
    IconEdit,
    IconTrash,
    IconDownload,
    IconMail,
    IconArrowNarrowLeft,
    IconChevronLeft,
    IconChevronRight,
    IconShare,
    IconDeviceFloppy,
    IconPresentation,
    IconInfoCircle,
    IconFileUpload,
    IconCode,
    IconCopyPlus,
} from '@tabler/icons-react';
import { Artifact, ArtifactBlockDetail } from "@/types/artifacts";
import { ArtifactContentBlock } from "./ArtifactsContentBlock";
import { lzwCompress, lzwUncompress } from "@/utils/app/lzwCompression";
import { ArtifactEditor } from "./ArtifactEditor";
import toast from "react-hot-toast";
import { LoadingIcon } from "@/components/Loader/LoadingIcon";
import { getAllArtifacts, saveArtifact, shareArtifact } from "@/services/artifactsService";
import { downloadArtifacts, uploadArtifact } from "@/utils/app/artifacts";
import { AddEmailWithAutoComplete } from "../Emails/AddEmailsAutoComplete";
import { Group } from "@/types/groups";
import { includeGroupInfoBox } from "../Emails/EmailsList";
import { Conversation } from "@/types/chat";
import { LatestExportFormat } from "@/types/export";
import React from "react";
import { ArtifactPreview } from "./ArtifactPreview";
import { CodeBlockDetails, extractCodeBlocksAndText } from "@/utils/app/codeblock";
import ActionButton from "../ReusableComponents/ActionButton";
import { getDateName } from "@/utils/app/date";
import { getUserIdentifier } from "@/utils/app/data";

  interface Props {
    artifactIndex: number;
}


export const Artifacts: React.FC<Props> = ({artifactIndex}) => { //artifacts 
    const {state:{statsService, selectedConversation, selectedArtifacts, artifactIsStreaming, 
                  conversations, folders, groups, featureFlags, amplifyUsers},
           dispatch:homeDispatch, handleUpdateSelectedConversation} = useContext(HomeContext);

    const [selectArtifactList, setSelectArtifactList] = useState<Artifact[]>(selectedArtifacts ?? []);
    const [versionIndex, setVersionIndex] = useState<number>(artifactIndex || (selectArtifactList?.length ?? 1) - 1);
    
    
    const getArtifactContents = () => {
        const artifact = selectArtifactList?.[versionIndex];
        return artifact ? lzwUncompress(artifact.contents) : '';
    }
    
    const [codeBlocks, setCodeBlocks] = useState<CodeBlockDetails[]>([]);

    // Add state for dynamic width adjustment
    const [dynamicWidth, setDynamicWidth] = useState<string>('auto');
    const artifactsRef = useRef<HTMLDivElement>(null);


    useEffect(() => {
        setIsPreviewing(false);
        setIsEditing(false);
        setIsSharing(false);
        
        if (!artifactIsStreaming)  setCodeBlocks(extractCodeBlocksAndText(getArtifactContents()));
        console.log(codeBlocks);
    }, [artifactIsStreaming, versionIndex, selectArtifactList]);

    // Add ResizeObserver to detect space usage
    useEffect(() => {
        const detectSpaceUsage = () => {
            const mainContainer = document.querySelector('.flex.h-full');
            const chatScrollWindow = document.querySelector('#chatScrollWindow');
            
            if (mainContainer && chatScrollWindow) {
                const containerRect = mainContainer.getBoundingClientRect();
                const chatRect = chatScrollWindow.getBoundingClientRect();
                
                // Calculate how much of the chat area is actually being used
                const chatContentElements = chatScrollWindow.querySelectorAll('.enhanced-chat-message');
                let maxContentWidth = 0;
                
                chatContentElements.forEach(element => {
                    const elementRect = element.getBoundingClientRect();
                    if (elementRect.width > maxContentWidth) {
                        maxContentWidth = elementRect.width;
                    }
                });
                
                // If chat content is narrow, signal the grid to be more flexible
                const chatAreaWidth = chatRect.width;
                const utilizationRatio = maxContentWidth / chatAreaWidth;
                
                if (utilizationRatio < 0.6) {
                    // Chat is using less than 60% of its space, expand artifacts
                    setDynamicWidth('calc(100vw - 400px)'); // Reduced from 300px to 400px to give more space to chat
                } else {
                    setDynamicWidth('40vw'); // Reduced from 50vw to 40vw for default size
                }
                
                // Apply the change to the parent grid container
                const gridContainer = mainContainer.querySelector('.grid.grid-cols-2');
                if (gridContainer) {
                    if (utilizationRatio < 0.6) {
                        (gridContainer as HTMLElement).style.gridTemplateColumns = '3fr 2fr'; // Changed from 1fr 2fr to 3fr 2fr (60/40 split favoring chat)
                    } else {
                        (gridContainer as HTMLElement).style.gridTemplateColumns = '3fr 2fr'; // Changed from 1fr 1fr to 3fr 2fr (60/40 split favoring chat)
                    }
                }
            }
        };

        // Immediate detection on mount
        detectSpaceUsage();
        
        const handleResize = throttle(detectSpaceUsage, 250);
        window.addEventListener('resize', handleResize);

        const handleArtifactEvent = (event: any) => {
            // Immediate detection when artifacts open/close
            setTimeout(detectSpaceUsage, 0);
            // Also check after DOM settles
            setTimeout(detectSpaceUsage, 50);
        };
        
        window.addEventListener('openArtifactsTrigger', handleArtifactEvent);

        // Check when chat content changes (messages added/edited)
        const handleChatReRender = () => {
            setTimeout(detectSpaceUsage, 100);
        };
        window.addEventListener('triggerChatReRender', handleChatReRender);

        return () => {
            window.removeEventListener('resize', handleResize);
            window.removeEventListener('openArtifactsTrigger', handleArtifactEvent);
            window.removeEventListener('triggerChatReRender', handleChatReRender);
        };
    }, []);


    const conversationsRef = useRef(conversations);

    useEffect(() => {
        conversationsRef.current = conversations;
    }, [conversations]);

    const foldersRef = useRef(folders);

    useEffect(() => {
        foldersRef.current = folders;
    }, [folders]);


    useEffect(() => {
        setVersionIndex(artifactIndex);
    },[artifactIndex])



    useEffect(() => {
        if (selectedArtifacts) {
            setSelectArtifactList(selectedArtifacts);
            // Clamp versionIndex when the list changes length
            setVersionIndex(i => Math.min(i, Math.max(0, selectedArtifacts.length - 1)));
        }
    },[selectedArtifacts]);

    const artifactEndRef = useRef<HTMLDivElement>(null);

    const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
    const [isUploading, setIsUploading] = useState<boolean>(false);
    const [isEditing, setIsEditing] = useState<boolean>(false);
    const [isPreviewing, setIsPreviewing] = useState<boolean>(false);
    const [isSaving, setIsSaving] = useState<boolean>(false);
    const [isSharing, setIsSharing] = useState<boolean>(false);
    // const [isSharing, setIsSharing] = useState<boolean>(false);
    const [tags, setTags] = useState<string[]>([]);
    const [allEmails, setAllEmails] = useState<Array<string> | null>(null);
    const [shareWith, setShareWith] = useState<string[]>([]);
    const { data: session } = useSession();
    const user = session?.user; // Needed as email since sharing shows emails not usernames

    const [messagedCopied, setMessageCopied] = useState(false);
    const [innerHeight, setInnerHeight] = useState(window.innerHeight);
    const [isLoading, setIsLoading] = useState<string>('');
    const [showDownloadMenu, setShowDownloadMenu] = useState(false);
    const [downloadMenuPosition, setDownloadMenuPosition] = useState({ x: 0, y: 0 });
    const downloadMenuRef = useRef<HTMLDivElement>(null);
    const downloadHoverTimeoutRef = useRef<NodeJS.Timeout | null>(null);

    // Copy menu state (similar to ChatMessage)
    const [showCopyMenu, setShowCopyMenu] = useState(false);
    const [copyMenuPosition, setCopyMenuPosition] = useState({ x: 0, y: 0 });
    const copyMenuRef = useRef<HTMLDivElement>(null);
    const copyHoverTimeoutRef = useRef<NodeJS.Timeout | null>(null);
    const artifactContentRef = useRef<HTMLDivElement>(null);

    // Visualization Preview/Code toggle — driven by the ArtifactPanelLayer via custom event
    const [showCodeView, setShowCodeView] = useState(false);
    useEffect(() => {
        const handler = (e: Event) => {
            const detail = (e as CustomEvent).detail;
            if (typeof detail?.showCode === 'boolean') setShowCodeView(detail.showCode);
        };
        window.addEventListener('vizCodeToggle', handler);
        return () => window.removeEventListener('vizCodeToggle', handler);
    }, []);

    useEffect(() => {
        const fetchEmails = async () => {
            const emailSuggestions = Object.values(amplifyUsers); // Extract email values for display
            // add groups  #groupName
            const groupForMembers = groups.map((group:Group) => `#${group.name}`);
            setAllEmails(emailSuggestions ? [...emailSuggestions,
                                             ...groupForMembers].filter((e: string) => e !== user?.email) : []);
        };
        if (!allEmails) fetchEmails();
    }, [open]);

    const scrollDown = () => {
        if (artifactIsStreaming) {
            artifactEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    };

    const throttledScrollDown = throttle(scrollDown, 250);
    
    useEffect(() => {
        throttledScrollDown();
    }, [selectedConversation, throttledScrollDown]);

    useEffect(() => {
        if (isSaving || isSharing || isUploading) setIsModalOpen(true);
        if (!isSaving && !isSharing && !isUploading) setIsModalOpen(false);
    }, [isSaving, isSharing, isUploading]);

    
    // Process emails and handle group expansion
    const processEmailEntries = (entries: string[]) => {
        let entriesWithGroupMembers: string[] = [];

        entries.forEach((e: string) => {
            if (e.startsWith('#')) {
                const group = groups.find((g: Group) => g.name === e.slice(1));
                if (group) {
                    entriesWithGroupMembers = [...entriesWithGroupMembers,
                    ...Object.keys(group.members).filter((member: string) => member !== getUserIdentifier(user))];
                }
            } else {
                // Convert email to username for storage
                const username = Object.keys(amplifyUsers).find(key => amplifyUsers[key] === e);
                entriesWithGroupMembers.push(username || e);
            }
        });

        // Filter valid entries (emails or usernames) and avoid duplicates
        const newEmails = entriesWithGroupMembers.filter(entry => {
            const isEmail = /^\S+@\S+\.\S+$/.test(entry);
            const isValidUsername = Object.keys(amplifyUsers).includes(entry);
            return (isEmail || isValidUsername) && !shareWith.includes(entry);
        });
        
        if (newEmails.length > 0) {
            setShareWith([...shareWith, ...newEmails]);
        }
    };

    // Handle both adding and removing emails
    const handleUpdateEmails = (updatedEmails: string[]) => {
        // Convert emails back to usernames for storage
        const usernames = updatedEmails.map(email => {
            const username = Object.keys(amplifyUsers).find(key => amplifyUsers[key] === email);
            return username || email;
        });
        
        // Check if we're adding or removing
        if (usernames.length > shareWith.length) {
            // Adding - find newly added ones
            const addedUsernames = usernames.filter(username => !shareWith.includes(username));
            if (addedUsernames.length > 0) {
                processEmailEntries(addedUsernames);
            }
        } else {
            // Removing or replacing - directly update
            setShareWith(usernames);
        }
    };


    useEffect(() => {
        const updateInnerWindow = () => {
            setInnerHeight(window.innerHeight);
        }
        // Listen to window resize to update the size
        window.addEventListener('resize', updateInnerWindow);
        return () => {
          window.removeEventListener('resize', updateInnerWindow);
        };
      }, []);

    useEffect(() => {
        const handleArtifactEvent = (event:any) => {
            const isArtifactsOpen = event.detail.isOpen;
            if (!isArtifactsOpen) cleanUp();
        };
        window.addEventListener('openArtifactsTrigger', handleArtifactEvent);
        return () => {
            window.removeEventListener('openArtifactsTrigger', handleArtifactEvent);
        };
    }, []);

    // Cleanup download hover timeout on unmount
    useEffect(() => {
        return () => {
            if (downloadHoverTimeoutRef.current) {
                clearTimeout(downloadHoverTimeoutRef.current);
            }
        };
    }, []);

    const cleanUp = () => {
        homeDispatch({field: "selectedArtifacts", value: undefined});
    }
    

    const handleChangeVersion = (index: number) => {
        setIsPreviewing(false);
        setIsEditing(false);
        if (artifactIsStreaming) {
            alert("Can't change artifact version while new version is streaming");
            return;
        }

        if (selectArtifactList && index < selectArtifactList.length && index >= 0) setVersionIndex(index);
    };

    // Copy formatted text with rich formatting preserved (like manual copy)
    const copyFormattedText = () => {
        statsService.copyArtifactEvent();
        if (!artifactContentRef.current) {
            // Fallback to raw content if ref not available
            if (navigator.clipboard && selectArtifactList) {
                navigator.clipboard.writeText(getArtifactContents());
            }
            return;
        }

        try {
            // Create a range and selection to copy the content with formatting
            const range = document.createRange();
            range.selectNodeContents(artifactContentRef.current);

            const selection = window.getSelection();
            if (!selection) return;

            selection.removeAllRanges();
            selection.addRange(range);

            // Execute copy command - this preserves rich text formatting
            document.execCommand('copy');

            // Clear selection
            selection.removeAllRanges();

            setMessageCopied(true);
            setTimeout(() => {
                setMessageCopied(false);
            }, 2000);
        } catch (error) {
            console.error('Copy failed:', error);
            // Fallback to plain text
            if (navigator.clipboard && selectArtifactList) {
                navigator.clipboard.writeText(getArtifactContents());
            }
        }

        setShowCopyMenu(false);
    };

    const copyRawMarkdown = () => {
        statsService.copyArtifactEvent();
        if (!navigator.clipboard) return;
        if (selectArtifactList) {
            const artifactContent = getArtifactContents();
            navigator.clipboard.writeText(artifactContent).then(() => {
                setMessageCopied(true);
                setTimeout(() => {
                    setMessageCopied(false);
                }, 2000);
            });
        }
        setShowCopyMenu(false);
    };

    const copyOnClick = () => {
        // Default behavior: copy formatted text
        copyFormattedText();
    };

    const calculateCopyMenuPosition = (buttonElement: HTMLElement) => {
        const rect = buttonElement.getBoundingClientRect();
        const menuWidth = 180;
        const menuHeight = 80;
        const padding = 10;

        let x = rect.left;
        let y = rect.bottom + 5;

        // Check right edge
        if (x + menuWidth > window.innerWidth) {
            x = rect.right - menuWidth;
        }

        // Check bottom edge
        if (y + menuHeight > window.innerHeight) {
            y = rect.top - menuHeight - 5;
        }

        // Check left/top edges
        if (x < padding) x = padding;
        if (y < padding) y = padding;

        return { x, y };
    };

    const handleCopyHoverStart = (e: React.MouseEvent<HTMLButtonElement>) => {
        const button = e.currentTarget;
        if (copyHoverTimeoutRef.current) {
            clearTimeout(copyHoverTimeoutRef.current);
        }
        copyHoverTimeoutRef.current = setTimeout(() => {
            const position = calculateCopyMenuPosition(button);
            setCopyMenuPosition(position);
            setShowCopyMenu(true);
        }, 500);
    };

    const handleCopyHoverEnd = () => {
        if (copyHoverTimeoutRef.current) {
            clearTimeout(copyHoverTimeoutRef.current);
            copyHoverTimeoutRef.current = null;
        }
        setTimeout(() => {
            if (copyMenuRef.current) {
                const isHoveringMenu = copyMenuRef.current.matches(':hover');
                if (!isHoveringMenu) {
                    setShowCopyMenu(false);
                }
            } else {
                setShowCopyMenu(false);
            }
        }, 100);
    };

    const handleCopyMenuMouseLeave = () => {
        setShowCopyMenu(false);
    };

    // Cleanup timeout on unmount
    useEffect(() => {
        return () => {
            if (copyHoverTimeoutRef.current) {
                clearTimeout(copyHoverTimeoutRef.current);
            }
        };
    }, []);

    const handleEditArtifact = (editedContent: string) => {
        statsService.editArtifactEvent();
        if (selectedConversation) {
            const updatedConversation = { ...selectedConversation };
            let currentArtifact = selectArtifactList[versionIndex];
            const curLen = selectArtifactList.length;
            // if the versionIndex is the last then just update the artifact
            let updatedArtifacts = selectArtifactList;
            const newContent =  lzwCompress(editedContent)
            if (versionIndex === curLen - 1) {
                currentArtifact.contents = newContent;
                updatedArtifacts = [
                    ...selectArtifactList.slice(0, versionIndex), 
                    currentArtifact
                ];
                
            } else { // else create a new version and add it
                let newVersion = cloneDeep(currentArtifact);
                newVersion.version = selectArtifactList[curLen - 1].version + 1;
                newVersion.contents = newContent;
                newVersion.createdAt = getDateName();
                updatedArtifacts = [...selectArtifactList, newVersion];

                const lastMessageData = updatedConversation.messages.slice(-1)[0].data;
                updatedConversation.messages.slice(-1)[0].data.artifacts = [...(lastMessageData.artifacts ?? []), {artifactId: newVersion.artifactId, name: newVersion.name, createdAt:  newVersion.createdAt, description: newVersion.description, version: newVersion.version} as ArtifactBlockDetail];

            }
            if (selectedConversation) handleUpdateConversationArtifacts(updatedConversation, currentArtifact.artifactId, updatedArtifacts);
            setVersionIndex(updatedArtifacts.length - 1);
            setCodeBlocks(extractCodeBlocksAndText(getArtifactContents()));

        }
    };

    const handleCopyVersion = () => {
        statsService.addCopyOfArtifactEvent();
        const curLen = selectArtifactList.length;
        if (selectedConversation) {
            const updatedConversation = { ...selectedConversation };
            let copyArtifact = cloneDeep(selectArtifactList[versionIndex]);
            copyArtifact.createdAt = getDateName();
            copyArtifact.version = selectArtifactList[curLen - 1].version + 1;
            let updatedArtifacts =  [
                            ...selectArtifactList, 
                            copyArtifact
                        ];
            
            const lastMessageData = updatedConversation.messages.slice(-1)[0].data;
            updatedConversation.messages.slice(-1)[0].data.artifacts = [...(lastMessageData.artifacts ?? []), {artifactId: copyArtifact.artifactId,  name: copyArtifact.name, createdAt:  copyArtifact.createdAt, description: copyArtifact.description, version: copyArtifact.version} as ArtifactBlockDetail];

            handleUpdateConversationArtifacts(updatedConversation, copyArtifact.artifactId, updatedArtifacts);
            setVersionIndex(updatedArtifacts.length - 1);   

        }
        
    }



    const handleUpdateConversationArtifacts = (updatedConversation: Conversation, artifactId:string, updatedArtifacts: Artifact[]) => {
        setSelectArtifactList(updatedArtifacts);
        homeDispatch({field: "selectedArtifacts", value: updatedArtifacts});
        updatedConversation.artifacts = updatedArtifacts.length === 0 ? {...updatedConversation.artifacts} :
                                                                        { ...updatedConversation.artifacts, 
                                                                            [artifactId]: updatedArtifacts
                                                                        };
        handleUpdateSelectedConversation(updatedConversation);
       
    }


    const handleDeleteArtifact = () => {
        statsService.deleteArtifactEvent();
        if (selectArtifactList) {
            const updatedArtifacts = selectArtifactList.filter((_, idx) => idx !== versionIndex);
            const artifactId:string = selectArtifactList[versionIndex].artifactId;
            if (selectedConversation) handleUpdateConversationArtifacts({...selectedConversation}, artifactId, updatedArtifacts);

            if (updatedArtifacts.length === 0 ) {
                handleCloseArtifactMode();
            } else {
                if (versionIndex === updatedArtifacts.length) setVersionIndex(versionIndex - 1);
                toast("Artifact Removed");
            } 
        }

    }


    const handleShareArtifact = async () => {
// add users email model 
        setIsLoading('Sharing Artifact...');
        
        // Check if we have emails to share with
        if (shareWith.length === 0) {
            setIsLoading('');
            alert('Please add at least one email address to share with.');
            return;
        }
        
        statsService.shareArtifactEvent(selectArtifactList[versionIndex], shareWith);
        const result = await shareArtifact(selectArtifactList[versionIndex], shareWith);
        const outsideOrganization: string[] = Array.isArray(result?.outsideOrganization) ? result.outsideOrganization : [];
        if (result.success) {
            toast("Shared Successfully");
            if (outsideOrganization.length) alert(`Not shared with ${outsideOrganization.join(', ')}. Artifacts can only be shared within your organization.`);
        } else if (outsideOrganization.length) {
            alert(result.message || "Artifacts can only be shared within your organization.");
        } else {
            alert("Shared failed, please try again later...");
        }
        setIsLoading('');
        setIsSharing(false);
        setShareWith([]);
    }

    const calculateDownloadMenuPosition = (buttonElement: HTMLElement) => {
        const rect = buttonElement.getBoundingClientRect();
        const menuWidth = 200;
        const menuHeight = 160;
        const padding = 10;

        // Start position: bottom-left of button
        let x = rect.left;
        let y = rect.bottom + 5;

        // If menu would go off right edge, align to right side of button
        if (x + menuWidth > window.innerWidth) {
            x = rect.right - menuWidth;
        }

        // If menu would go off bottom edge, position above button
        if (y + menuHeight > window.innerHeight) {
            y = rect.top - menuHeight - 5;
        }

        // Ensure menu doesn't go off left edge
        if (x < padding) {
            x = padding;
        }

        // Ensure menu doesn't go off top edge
        if (y < padding) {
            y = padding;
        }

        return { x, y };
    };

    const handleDownloadHoverStart = (e: React.MouseEvent<HTMLButtonElement>) => {
        const button = e.currentTarget;

        // Clear any existing timeout
        if (downloadHoverTimeoutRef.current) {
            clearTimeout(downloadHoverTimeoutRef.current);
        }

        // Set timeout to show menu after 500ms
        downloadHoverTimeoutRef.current = setTimeout(() => {
            const position = calculateDownloadMenuPosition(button);
            setDownloadMenuPosition(position);
            setShowDownloadMenu(true);
        }, 500);
    };

    const handleDownloadHoverEnd = () => {
        // Clear timeout if user stops hovering before menu shows
        if (downloadHoverTimeoutRef.current) {
            clearTimeout(downloadHoverTimeoutRef.current);
            downloadHoverTimeoutRef.current = null;
        }

        // Add a small delay before hiding to allow moving to menu
        setTimeout(() => {
            // Check if mouse is over the menu
            if (downloadMenuRef.current) {
                const isHoveringMenu = downloadMenuRef.current.matches(':hover');
                if (!isHoveringMenu) {
                    setShowDownloadMenu(false);
                }
            } else {
                setShowDownloadMenu(false);
            }
        }, 100);
    };

    const handleDownloadMenuMouseLeave = () => {
        setShowDownloadMenu(false);
    };

    const handleDownloadArtifact = async () => {
        statsService.downloadArtifactEvent();
        setIsLoading('Downloading Artifact...');
        const artifact = selectArtifactList[versionIndex];
        const artifactContent = getArtifactContents();
        await downloadArtifacts(artifact.name.replace(/\s+/g, '_'), artifactContent, codeBlocks);
        setIsLoading('');
        setShowDownloadMenu(false);
    }

    const handleDownloadAsText = async () => {
        statsService.downloadArtifactEvent();
        setIsLoading('Downloading as Text...');
        const artifact = selectArtifactList[versionIndex];
        const artifactContent = getArtifactContents();
        const blob = new Blob([artifactContent], { type: 'text/plain' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${artifact.name.replace(/\s+/g, '_')}.txt`;
        a.click();
        URL.revokeObjectURL(url);
        setIsLoading('');
        setShowDownloadMenu(false);
    };

    const handleDownloadAsMarkdown = async () => {
        statsService.downloadArtifactEvent();
        setIsLoading('Downloading as Markdown...');
        const artifact = selectArtifactList[versionIndex];
        const artifactContent = getArtifactContents();
        const blob = new Blob([artifactContent], { type: 'text/markdown' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${artifact.name.replace(/\s+/g, '_')}.md`;
        a.click();
        URL.revokeObjectURL(url);
        setIsLoading('');
        setShowDownloadMenu(false);
    };

    const handleDownloadAsWord = async () => {
        statsService.downloadArtifactEvent();
        setIsLoading('Downloading as Word...');
        const artifact = selectArtifactList[versionIndex];
        const artifactContent = getArtifactContents();

        // Force Word conversion regardless of content
        const exportedConversations: Conversation[] = [{
            id: artifact.artifactId,
            name: artifact.name,
            messages: [{
                role: 'assistant',
                content: artifactContent,
                id: `artifact-msg-${Date.now()}`,
                type: undefined,
                data: undefined
            }],
            model: { id: 'artifact', name: 'Artifact' },
            prompt: '',
            temperature: 0.5,
            folderId: '',
            promptTemplate: null
        } as Conversation];

        const downloadData: LatestExportFormat = {
            version: 4,
            history: exportedConversations,
            folders: [],
            prompts: [],
        };

        const conversionOptions = {
            assistantHeader: "",
            conversationHeader: "",
            format: "docx",
            messageHeader: "",
            userHeader: "",
            includeConversationName: false
        };

        try {
            const { convert } = await import('@/services/downloadService');
            const result = await convert(conversionOptions, downloadData);
            console.log("[DOWNLOAD WORD] Conversion result:", result);

            if (result.success) {
                const downloadUrl = result.data.url;
                console.log("[DOWNLOAD WORD] Download URL:", downloadUrl);

                const checkReady = async (url: string, triesLeft: number = 60): Promise<void> => {
                    try {
                        const response = await fetch(url);
                        console.log("[DOWNLOAD WORD] Fetch response status:", response.status, response.statusText);
                        if (response.ok) {
                            const blob = await response.blob();
                            console.log("[DOWNLOAD WORD] Downloaded blob size:", blob.size, "type:", blob.type);

                            // Check if the blob is actually a Word document
                            const isWordDoc = blob.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
                                            blob.type === 'application/msword';

                            if (!isWordDoc) {
                                console.error("[DOWNLOAD WORD] Backend returned non-Word document. MIME type:", blob.type);
                                console.error("[DOWNLOAD WORD] Falling back to text download.");
                                handleDownloadAsText();
                                return;
                            }

                            const blobUrl = URL.createObjectURL(blob);
                            const a = document.createElement('a');
                            a.href = blobUrl;
                            a.download = `${artifact.name.replace(/\s+/g, '_')}.docx`;
                            a.click();
                            URL.revokeObjectURL(blobUrl);
                        } else if (triesLeft > 0) {
                            setTimeout(() => checkReady(url, triesLeft - 1), 1000);
                        } else {
                            console.error("Unable to download Word file. Falling back to text.");
                            handleDownloadAsText();
                        }
                    } catch (e) {
                        console.error("Failed to download Word file:", e);
                        handleDownloadAsText();
                    }
                };

                await checkReady(downloadUrl);
            } else {
                console.error("Word conversion failed. Falling back to text.");
                handleDownloadAsText();
            }
        } catch (error) {
            console.error("Error during Word download:", error);
            handleDownloadAsText();
        }

        setIsLoading('');
        setShowDownloadMenu(false);
    };

    const handleUploadAsFile = async () => {
        statsService.uploadArtifactAsFileEvent();
        setIsUploading(false);
        setIsLoading('Upload Artifact to Amplify File Manager...');
        const artifact = selectArtifactList[versionIndex];
        const artifactContent = getArtifactContents();
        await uploadArtifact(artifact.name.replace(/\s+/g, '_'), artifactContent, tags, false);
        handleTags();
        setIsLoading('');
    }

    const handleSaveArtifact = async () => {
        setIsSaving(false);
        setIsLoading('Saving Artifact...');
        const artifact = selectArtifactList[versionIndex];
        statsService.saveArtifactEvent({...artifact, tags: tags});
        const result = await saveArtifact({...artifact, tags: tags});
        setIsLoading('');
        if (result.success) {
            toast("Successully Saved Artifact");
            handleTags();
            // update artifacts
            const response = await getAllArtifacts();
            if (response.success) { 
                homeDispatch({ field: 'artifacts', value: response.data});  
            } else {
                console.log("Failed to save remote Artifacts.");
            } 
        } else {
            alert("Failed to save artifact at this time, please try again later.");
        }

    }

    const handleTags = () => {
        if (selectArtifactList[versionIndex].tags !== tags) {
            //update 
        }
        setTags([]);
    }


    const handleCloseArtifactMode = () => {
        window.dispatchEvent(new CustomEvent('openArtifactsTrigger', { detail: { isOpen: false }} ));
    };


const CancelSubmitButtons: React.FC<SubmitButtonProps> = ( { submitText, onSubmit, onCancel} ) => {
    return  <>
    <div className="flex flex-row items-center justify-end p-4">
        <button className="mr-2 w-full px-4 py-2 border rounded-lg shadow border-neutral-500 text-neutral-900 hover:bg-neutral-100 focus:outline-none dark:border-neutral-800 dark:border-opacity-50 dark:bg-white dark:text-black dark:hover:bg-neutral-300" 
            id="cancelArtifact"
            onClick={() => {
                onCancel();
                setIsModalOpen(false);
            }
            }
            >Cancel
        </button>
        <button className="w-full px-4 py-2 border rounded-lg shadow border-neutral-500 text-neutral-900 hover:bg-neutral-100 focus:outline-none dark:border-neutral-800 dark:border-opacity-50 dark:bg-white dark:text-black dark:hover:bg-neutral-300" 
            id="submitArtifact"
            onClick={onSubmit}
            >{submitText}
        </button>
    </div>
    
    </>

}

   // Safe accessor: never crashes on out-of-range index.
   // We do NOT return null here — #artifactsTab must stay in the DOM so that
   // ArtifactPanelLayer can inject its header.  Content sections guard themselves
   // with `currentArtifact &&` before accessing version-specific data.
   const currentArtifact = selectArtifactList && selectArtifactList.length > 0
       ? selectArtifactList[Math.min(versionIndex, selectArtifactList.length - 1)]
       : null;

   return (
   <div
        ref={artifactsRef}
        id="artifactsTab" 
        className={`text-base overflow-hidden h-full bg-gray-200 dark:bg-[#343541] text-black dark:text-white border-l border-black px-2`}
        style={{ width: dynamicWidth, minWidth: '400px', transition: 'width 0.3s ease-in-out' }}
   >
        <div className="flex flex-col h-full " > 
            {/* Modals */}
           
                {isLoading && 
                <div className="fixed top-14 ml-20 left-3/4 transform translate-x-3/4 z-[9999] pointer-events-none animate-float">
                    <div className="p-3 flex flex-row items-center border border-gray-500 bg-[#202123] rounded-lg shadow-xl pointer-events-auto">
                        <LoadingIcon style={{ width: "24px", height: "24px" }}/>
                        <span className="text-lg font-bold ml-2 text-white">{isLoading}</span>
                    </div>
                </div>}

                {(isModalOpen) &&  
                    <div className="shadow-xl flex justify-center w-full">
                        <div id="shareArtifactModal" className="p-4  border border-gray-500 rounded z-50 absolute bg-white dark:bg-[#444654]" style={{ transform: `translateY(50%)`}}>

                        
                    {isSharing && <div className="flex flex-col gap-2" >

                        {"Send Amplify Artifact"}
                        {featureFlags.assistantAdminInterface && groups && groups.length > 0  &&  <>{includeGroupInfoBox}</>}
                        
                        <AddEmailWithAutoComplete
                            id="artifactShare"
                            emails={shareWith.map(username => amplifyUsers[username] || username)}
                            allEmails={allEmails || []}
                            handleUpdateEmails={handleUpdateEmails}
                            displayEmails={true}
                        />

                        <CancelSubmitButtons
                        submitText="Share"
                        onSubmit={() => handleShareArtifact()}
                        onCancel={() => setIsSharing(false)}
                        />
                    </div>
                    }

                    </div>
                    </div>
                }


            <label id="artifactsLabel" className="mt-4 text-[36px] text-center"> Artifacts</label>
            <div className='absolute top-5 mr-auto ml-8 w-[26px]'> 
                
                <ActionButton
                        id="closeArtifactWindow"
                        handleClick={handleCloseArtifactMode}
                        title="Close">
                        <IconArrowNarrowLeft size={34} />
                </ActionButton> 

            </div>
            
            <div className="flex justify-center items-center flex-1">
                <div className="w-full flex flex-row justify-between">
                    
                    <div className="flex flex-col flex-1 px-2 min-w-0" id="artifactsTextDisplay">
                        
                        {!isEditing && !isPreviewing && currentArtifact && (
                            <div className="mt-8 flex flex-grow overflow-y-auto overflow-x-hidden justify-center" style={{height: innerHeight - 140}}
                                 ref={artifactContentRef}
                            >
                                <ArtifactContentBlock
                                    artifactIsStreaming={artifactIsStreaming}
                                    selectedArtifact={currentArtifact}
                                    artifactId={currentArtifact.artifactId}
                                    versionIndex={versionIndex}
                                    artifactEndRef={artifactEndRef}
                                    showCodeView={showCodeView}
                                />
                            </div>
                            
                        )}
                        
                        {isEditing && ( 
                           
                            <ArtifactEditor
                                handleEditArtifact={handleEditArtifact}
                                setIsEditing={setIsEditing}
                                isEditing={isEditing}
                                artifactContent={getArtifactContents()}
                                blocks={codeBlocks}
                                height={innerHeight - 210}
                            /> 
                            
                        )} 
                        { isPreviewing && currentArtifact &&
                            <ArtifactPreview codeBlocks={codeBlocks} artifactContent={getArtifactContents()} type={currentArtifact.type} height={innerHeight - 160}/>
                        }
                        {selectArtifactList && 
                            <div className='mt-4 flex flex-row w-full'  title={`${versionIndex + 1} of ${selectArtifactList?.length}`}> 
                                    { !artifactIsStreaming && !isEditing && 
                                        <div className="flex"> 
                                        <VersionChangeButton
                                            nextIndex={versionIndex - 1}
                                            onClick={(i)=> handleChangeVersion(i)}
                                            isDisabled={versionIndex - 1 < 0}
                                            icon={<IconChevronLeft size={22}/>}
                                        />
                                        <VersionChangeButton
                                            nextIndex={versionIndex + 1}
                                            onClick={(i)=> handleChangeVersion(i)}
                                            isDisabled={versionIndex + 1 === selectArtifactList.length}
                                            icon={<IconChevronRight size={22}/>}
                                        />
                                        </div>
                                    }
                                    <div className=" ml-2 w-[550px] flex justify-center overflow-hidden">
                                        <label className="mt-1.5 whitespace-nowrap max-w-[540px] block overflow-x-auto" id="versionNumber" title={currentArtifact?.createdAt ?? ''}>
                                            <span> {currentArtifact?.name ?? ''} </span>
                                            {"  - Version: "}
                                            {currentArtifact?.version ?? ''}
                                        </label>
                                    </div>

                            </div>
                        }
                    </div>
                    

                    <div className="enhanced-chat-icons-vertical h-min mt-8 flex flex-col gap-3 items-center p-2 border border-gray-500 dark:border-gray-500 shadow-[0_2px_4px_rgba(0,0,0,0.3)] flex-shrink-0 ml-2">
                        {isPreviewing ?
                            <button
                            className="enhanced-chat-icon-button"
                            id="viewCode"
                            onClick={() => {
                                setIsPreviewing(false)}}
                            title="View Code"
                            disabled={artifactIsStreaming}
                            >
                            <IconCode size={24}/>
                            </button> :             
                            <button
                                className="enhanced-chat-icon-button"
                                id="previewArtifact"
                                onClick={() => {
                                    setIsEditing(false); 
                                    setIsPreviewing(true);
                                    if (currentArtifact) statsService.previewArtifactEvent(currentArtifact.type);
                                }}
                                title="Preview Artifact"
                                disabled={artifactIsStreaming}
                            >
                                <IconPresentation size={24}/>
                            </button> }
                        <button
                            className="enhanced-chat-icon-button"
                            id="saveArtifact"
                            onClick={() => {
                                setIsSharing(false); 
                                setIsUploading(false);
                                setIsSaving(true);

                                handleSaveArtifact();
                            }}
                            title="Save Artifact"
                            disabled={artifactIsStreaming}
                        >
                            <IconDeviceFloppy size={24}/>
                        </button>

                        <button
                            className="enhanced-chat-icon-button"
                            id="uploadArtifactAFM"
                            onClick={() => {
                                setIsSaving(false);
                                setIsSharing(false);
                                setIsUploading(true);

                                handleUploadAsFile();
                            }}
                            title="Upload Artifact To Amplify File Manager"
                            disabled={artifactIsStreaming}
                        >
                            <IconFileUpload size={24}/>
                        </button>

                        <button
                            className="enhanced-chat-icon-button"
                            id="addVersionCopy"
                            onClick={handleCopyVersion}
                            title="Add Version Copy To Artifact List"
                            disabled={artifactIsStreaming}
                        >
                            <IconCopyPlus size={24}/>
                        </button>
                        
                        {messagedCopied ? (
                            <IconCheck
                                size={24}
                                className="text-green-500 dark:text-green-400"
                            />
                        ) : (
                            <button
                                className="enhanced-chat-icon-button"
                                id="copyArtifact"
                                onClick={copyOnClick}
                                onMouseEnter={handleCopyHoverStart}
                                onMouseLeave={handleCopyHoverEnd}
                                title="Copy Artifact (hover for options)"
                                disabled={artifactIsStreaming}
                            >
                                <IconCopy size={24}/>
                            </button>

                        )}

                        <button
                            className="enhanced-chat-icon-button"
                            id="downlaodArtifact"
                            onClick={handleDownloadArtifact}
                            onMouseEnter={handleDownloadHoverStart}
                            onMouseLeave={handleDownloadHoverEnd}
                            disabled={artifactIsStreaming}
                        >
                            <IconDownload size={24}/>
                        </button>

                        <button
                            className="enhanced-chat-icon-button"
                            id="emailArtifact"
                            title="Email Artifact"
                            disabled={artifactIsStreaming}
                            onClick={()=> statsService.mailArtifactEvent()}
                        >
                            <a className=""
                                href={`mailto:?body=${encodeURIComponent( getArtifactContents() )}`}>
                                <IconMail size={22}/>
                            </a>
                            
                        </button>

                        <button
                            className="enhanced-chat-icon-button"
                            id="shareArtifact"
                            onClick={() => {
                                setIsSaving(false);
                                setIsUploading(false);
                                setIsSharing(true);
                                }}
                            title="Share Artifact"
                            disabled={artifactIsStreaming}
                        >
                            <IconShare size={24}/>
                        </button>

                        <button
                            className="enhanced-chat-icon-button"
                            id="editArtifact"
                            onClick={() => {
                                setIsPreviewing(false); 
                                setIsEditing(!isEditing);
                            } }
                            title="Edit Artifact"
                            disabled={artifactIsStreaming}
                        >
                            <IconEdit size={24}/>
                        </button>


                        <button
                            className="enhanced-chat-icon-button"
                            id="deleteVersion"
                            onClick={handleDeleteArtifact}
                            title="Delete Version"
                            disabled={artifactIsStreaming}
                        >
                            <IconTrash size={24}/>
                        </button>
                      
                    </div>
                </div>
                
            </div>
            {(artifactIsStreaming &&
                <div style={{ transform: 'translateX(20px) translateY(-40px)' }}>
                <Loader type="ping" size="48"/>
                </div>
            )}
        </div>

        {/* Download Options Menu */}
        {showDownloadMenu && (
            <div
                ref={downloadMenuRef}
                className="fixed bg-white dark:bg-[#343541] border border-gray-200 dark:border-gray-600 rounded-md shadow-xl z-[100] min-w-[200px]"
                style={{
                    top: `${downloadMenuPosition.y}px`,
                    left: `${downloadMenuPosition.x}px`,
                }}
                onMouseLeave={handleDownloadMenuMouseLeave}
            >
                <button
                    className="w-full px-3 py-2 text-left hover:bg-gray-100 dark:hover:bg-[#40414f] text-sm flex items-center gap-2 text-gray-800 dark:text-gray-200 transition-colors"
                    onClick={handleDownloadArtifact}
                    title="Amplify decides best download format"
                >
                    <IconDownload size={16} />
                    <span className="whitespace-nowrap">Recommended Download</span>
                </button>
                <div className="border-t border-gray-200 dark:border-gray-600"></div>
                <button
                    className="w-full px-3 py-2 text-left hover:bg-gray-100 dark:hover:bg-[#40414f] text-sm flex items-center gap-2 text-gray-800 dark:text-gray-200 transition-colors"
                    onClick={handleDownloadAsText}
                >
                    <IconDownload size={16} />
                    <span className="whitespace-nowrap">Download as Text</span>
                </button>
                <div className="border-t border-gray-200 dark:border-gray-600"></div>
                <button
                    className="w-full px-3 py-2 text-left hover:bg-gray-100 dark:hover:bg-[#40414f] text-sm flex items-center gap-2 text-gray-800 dark:text-gray-200 transition-colors"
                    onClick={handleDownloadAsMarkdown}
                >
                    <IconDownload size={16} />
                    <span className="whitespace-nowrap">Download as Markdown</span>
                </button>
                <div className="border-t border-gray-200 dark:border-gray-600"></div>
                <button
                    className="w-full px-3 py-2 text-left hover:bg-gray-100 dark:hover:bg-[#40414f] text-sm flex items-center gap-2 text-gray-800 dark:text-gray-200 transition-colors"
                    onClick={handleDownloadAsWord}
                >
                    <IconDownload size={16} />
                    <span className="whitespace-nowrap">Download as Word</span>
                </button>
            </div>
        )}

        {/* Copy menu - appears on hover */}
        {showCopyMenu && (
            <div
                ref={copyMenuRef}
                className="fixed bg-white dark:bg-[#343541] border border-gray-200 dark:border-gray-600 rounded-md shadow-xl z-[100] min-w-[180px]"
                style={{
                    top: `${copyMenuPosition.y}px`,
                    left: `${copyMenuPosition.x}px`,
                }}
                onMouseLeave={handleCopyMenuMouseLeave}
            >
                <button
                    className="w-full px-3 py-2 text-left hover:bg-gray-100 dark:hover:bg-[#40414f] text-sm flex items-center gap-2 text-gray-800 dark:text-gray-200 transition-colors"
                    onClick={copyFormattedText}
                >
                    <IconCopy size={16} />
                    <span className="whitespace-nowrap">Copy Formatted</span>
                </button>
                <div className="border-t border-gray-200 dark:border-gray-600"></div>
                <button
                    className="w-full px-3 py-2 text-left hover:bg-gray-100 dark:hover:bg-[#40414f] text-sm flex items-center gap-2 text-gray-800 dark:text-gray-200 transition-colors"
                    onClick={copyRawMarkdown}
                >
                    <IconCopy size={16} />
                    <span className="whitespace-nowrap">Copy Markdown</span>
                </button>
            </div>
        )}

    </div>

) 
   
   
   

}


interface ButtonProps {
    nextIndex: number;
    onClick: (i:number) => void;
    isDisabled: boolean;
    icon: JSX.Element;
}

const VersionChangeButton: React.FC<ButtonProps> = ( { nextIndex, onClick, isDisabled, icon} ) => {
    return  <div className={`h-[32px] w-[32px] border border-neutral-300 dark:border-neutral-600 ${isDisabled ? "opacity-30": ""}`}>
                <button
                    className={`p-1 text-neutral-500 dark:text-neutral-400 ${isDisabled ? "" :"hover:text-black dark:hover:text-neutral-100"}`}
                    id="indexButton"
                    onClick={() => onClick(nextIndex)}
                    // title={isDisabled ? "":}
                    disabled={isDisabled}
                >
                    {icon}
                </button>
            </div>

}


interface SubmitButtonProps {
    submitText: string;
    onSubmit:() => void;
    onCancel:() => void;
}



