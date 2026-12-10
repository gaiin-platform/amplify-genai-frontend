// Provider Types
/** Automatic deletion of chat attachments nobody has opened for `days` (see the Document Retention card). Off by default. */
export interface DocumentRetention {
  isActive: boolean;
  days: number;
}

export const DOCUMENT_RETENTION_MIN_DAYS = 1;
export const DOCUMENT_RETENTION_MAX_DAYS = 3650;

/** The days entered must be a whole number in range. Checked before saving, because a number box can hold anything. */
export const documentRetentionDaysAreValid = (days: unknown): boolean =>
  typeof days === 'number' && Number.isInteger(days) && days >= DOCUMENT_RETENTION_MIN_DAYS && days <= DOCUMENT_RETENTION_MAX_DAYS;

export const ModelProviders = ['Azure', 'OpenAI', 'Bedrock', 'Gemini'];

// Used for updating data in the backend
export enum AdminConfigTypes {
    ADMINS = 'admins',
    EMBEDDINGS = 'embeddings',
    OPS = 'ops',
    FEATURE_FLAGS = 'featureFlags', 
    APP_VARS = 'applicationVariables',
    APP_SECRETS = 'applicationSecrets',
    OPENAI_ENDPOINTS = 'openaiEndpoints',
    AVAILABLE_MODELS = 'supportedModels',
    AST_ADMIN_GROUPS = 'assistantAdminGroups',
    PPTX_TEMPLATES = 'powerPointTemplates',
    AMPLIFY_GROUPS = 'amplifyGroups',
    RATE_LIMIT = 'rateLimit',
    PROMPT_COST_ALERT = 'promtCostAlert',
    EMAIL_SUPPORT = 'emailSupport',
    AI_EMAIL_DOMAIN = 'aiEmailDomain',
    INTEGRATIONS = 'integrations',
    WEB_SEARCH = 'webSearchConfig',
    DEFAULT_CONVERSATION_STORAGE = 'defaultConversationStorage',
    DEFAULT_MODELS = 'defaultModels',
    CRITICAL_ERRORS = 'criticalErrors',
    USER_DOCUMENTATION_URL = 'userDocumentationUrl',
    DEFAULT_TIMEZONE = 'defaultTimezone',
    DEFAULT_SMART_MESSAGES = 'defaultSmartMessages',
    SYSTEM_PROMPTS = 'systemPrompts',
    DEPLOYMENT_FEATURES = 'deploymentFeatures',
    DOCUMENT_RETENTION = 'documentRetention',
    // Slow-load response keys, not stored rows: the live parts of CRITICAL_ERRORS and WEB_SEARCH
    CRITICAL_ERRORS_STATUS = 'criticalErrorsStatus',
    WEB_SEARCH_KEY = 'webSearchKey',
  }

  // As tabs get added please keep track of where each config data lives
export type AdminTab = 'Configurations' | 'Feature Flags' | 'Feature Data' | 'Embeddings' | 'Supported Models' |
                        'Application Variables' | 'OpenAi Endpoints' | 'Ops' | 'Integrations' | 'Critical Errors' |
                        'System Prompts' | 'Deployment' | 'RAG Migration';

  //////////////////// Keep track of admin changes and the tabs they belong to ////////////////////

export const adminDataTabMap: Record<AdminTab, string[]> = {
    // Config Tab
    'Configurations': [
      AdminConfigTypes.ADMINS,
      AdminConfigTypes.RATE_LIMIT,
      AdminConfigTypes.PROMPT_COST_ALERT,
      AdminConfigTypes.AI_EMAIL_DOMAIN,
      AdminConfigTypes.EMAIL_SUPPORT,
      AdminConfigTypes.AMPLIFY_GROUPS,
      AdminConfigTypes.DEFAULT_CONVERSATION_STORAGE,
      AdminConfigTypes.DEFAULT_TIMEZONE,
      AdminConfigTypes.DEFAULT_SMART_MESSAGES,
      AdminConfigTypes.DOCUMENT_RETENTION,
    ],

    'Feature Flags' : [
      AdminConfigTypes.FEATURE_FLAGS,
    ],
  
    // Feature Data Tab
    'Feature Data': [
      AdminConfigTypes.AST_ADMIN_GROUPS,
      AdminConfigTypes.PPTX_TEMPLATES,
      // Direct uploads with no backend mapping
      'dataDisclosure', 
      'builtInAmplifyAssistants', 
      'apiDocumentation', 
    ],


    // Embeddings Tab
    'Embeddings': [
      AdminConfigTypes.EMBEDDINGS,
    ],
    'Supported Models' : [
      AdminConfigTypes.AVAILABLE_MODELS,
      AdminConfigTypes.DEFAULT_MODELS,
    ],
    'Application Variables' : [
      AdminConfigTypes.APP_VARS,
      AdminConfigTypes.APP_SECRETS,
      AdminConfigTypes.USER_DOCUMENTATION_URL,
    ],
    'OpenAi Endpoints' : [
      AdminConfigTypes.OPENAI_ENDPOINTS,
    ],
    
    'Ops' : [
      AdminConfigTypes.OPS,
    ],

    'Integrations' : [
      AdminConfigTypes.INTEGRATIONS,
      AdminConfigTypes.WEB_SEARCH
    ],

    'Critical Errors' : [
      AdminConfigTypes.CRITICAL_ERRORS
    ],

    'System Prompts': [
      AdminConfigTypes.SYSTEM_PROMPTS,
    ],

    'Deployment': [
      AdminConfigTypes.DEPLOYMENT_FEATURES,
    ],

    // Acts immediately through its own API; nothing to save from the modal.
    'RAG Migration': [],

  };
  

export interface FeatureFlag {
    enabled: boolean,
    userExceptions?: string[];
    amplifyGroupExceptions?: string[];
} 

// feature flags
export interface FeatureFlagConfig  { 
    [key: string]: FeatureFlag
}

// openai endpoints:
export interface Endpoint {
    url: string;
    key: string;
    isNew?: boolean;
}

export interface OpenAIModelsConfig {
    models: {
        [modelName: string]: {
            endpoints: Endpoint[];
        };
    }[];
}


// embedding
export interface Embedding  { 
    messageId: string;
    eventTime: string; 
    object: {
        key: string;
        size: number;
        user: string;
        chunkNumber?: number;
    }
    terminated?: boolean;

}

// embeddings
export interface EmbeddingsConfig  { 
    embeddings: Embedding[]
}


// available/supported Models 

  export interface SupportedModel {
    id: string;
    name: string;
    provider: string
    inputContextWindow: number; // maximum length of a message
    outputTokenLimit: number; // max num of tokens a model will respond with (most models have preset max of 4096)
    outputTokenCost: number;
    inputTokenCost: number;
    inputCachedTokenCost: number;
    inputWriteCachedTokenCost: number;
    description: string;
    exclusiveGroupAvailability: string[];
    supportsImages: boolean;
    supportsReasoning: boolean;
    supportsSystemPrompts: boolean;
    supportsImageGeneration: boolean;
    supportsVideo: boolean;
    systemPrompt: string;
    isAvailable: boolean;
    isBuiltIn: boolean;
}


export interface SupportedModelsConfig  { 
    [modelId: string]: SupportedModel;
}

export interface DefaultModelsConfig {
  'user': string,
  'advanced': string,
  'cheapest': string,
  'agent': string,
  'embeddings': string,
  'documentCaching': string,
}

export interface SystemPromptRecord {
  version: number;
  text: string;
}

export interface SystemPromptsConfig {
  schemaVersion: number;
  prompts: {
    'ordinaryChat.base': SystemPromptRecord;
    'webSearch.use': SystemPromptRecord;
    'artifacts.generate': SystemPromptRecord;
    'codeInterpreter.use': SystemPromptRecord;
    'amplifyHelper.base': SystemPromptRecord;
    [key: string]: SystemPromptRecord;
  };
}

export interface DeploymentFeaturesAvailability {
  promptHighlighter: boolean;
  artifacts: boolean;
  webSearch: boolean;
  codeInterpreter: boolean;
  memory: boolean;
}

export interface DeploymentFeaturesConfig {
  schemaVersion: number;
  availability: DeploymentFeaturesAvailability;
  allowClassicUiSwitch: boolean;
  routingEnabled?: boolean;
}



