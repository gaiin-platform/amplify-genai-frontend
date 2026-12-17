import { FC, ReactNode, useContext, useId, useState } from "react";
import HomeContext from '@/components/Home/home.context';
import { AdminConfigTypes} from "@/types/admin";
import { IntegrationsMap, integrationProviders, IntegrationSecretsMap, IntegrationProviders, IntegrationSecrets, AdminWebSearchConfig} from "@/types/integrations";
import { IconCheck, IconX, IconPlus } from "@tabler/icons-react";
import { capitalize } from "@/utils/app/data";
import { DisclosureChevron } from "@/components/NewUI/shared/DisclosureChevron";
import InputsMap from "@/components/ReusableComponents/InputMap";
import { translateIntegrationIcon } from "@/components/Integrations/IntegrationsDialog";
import { registerIntegrationSecrets } from "@/services/oauthIntegrationsService";
import toast from "react-hot-toast";
import { WebSearchIntegration } from "./WebSearchIntegration";

interface Props {
    integrations: IntegrationsMap | null;
    /** True while the connector lists are being fetched (the new admin panel fetches them on first open). */
    connectorsLoading?: boolean;
    setIntegrations: (i: IntegrationsMap) => void;

    integrationSecrets: IntegrationSecretsMap;
    setIntegrationSecrets: (s: IntegrationSecretsMap) => void;

    azureAdminConsentProvided: boolean;
    setAzureAdminConsentProvided: (value: boolean) => void;

    webSearchConfig: AdminWebSearchConfig | null;
    setWebSearchConfig: (config: AdminWebSearchConfig | null) => void;

    updateUnsavedConfigs: (t: AdminConfigTypes) => void;
}

const connectorActionClass = "inline-flex items-center gap-2 rounded-lg border border-[--border-subtle] bg-[--bg-raised] px-3 py-2 text-sm text-[--text-primary] enabled:hover:bg-[--bg-hover] focus:outline-none focus-visible:ring-2 focus-visible:ring-[--accent] disabled:opacity-60";

const ConnectorProviderSection: FC<{
    name: string;
    configured: boolean;
    children: ReactNode;
}> = ({ name, configured, children }) => {
    const [open, setOpen] = useState(false);
    const panelId = useId();

    return (
        <div className="rounded-xl border border-[--border-subtle] bg-[--bg-app]">
            <button
                type="button"
                aria-expanded={open}
                aria-controls={panelId}
                onClick={() => setOpen((wasOpen) => !wasOpen)}
                className="flex w-full items-center gap-2 rounded-xl px-4 py-3 text-left text-sm font-semibold text-[--text-primary] hover:bg-[--bg-hover] focus:outline-none focus-visible:ring-2 focus-visible:ring-[--accent]"
            >
                <DisclosureChevron open={open} className="text-[--text-secondary]" />
                {name}
                {!configured && !open && <IconPlus size={16} aria-hidden="true" className="ml-auto text-[--text-secondary]" />}
            </button>
            <div id={panelId} hidden={!open} className="border-t border-[--border-subtle] p-4">
                {open && children}
            </div>
        </div>
    );
};

export const IntegrationsTab: FC<Props> = ({integrations, connectorsLoading, setIntegrations, integrationSecrets, setIntegrationSecrets, azureAdminConsentProvided, setAzureAdminConsentProvided, webSearchConfig, setWebSearchConfig, updateUnsavedConfigs}) => {
    const { state: { featureFlags } } = useContext(HomeContext);

    const [secretsHasChanges, setSecretsHasChanges] = useState<string[]>([]);
    const [isRegisteringSecrets, setIsRegisteringSecrets] = useState<string>('');

    const handleUpdateIntegrations = (integrationsMap: IntegrationsMap) => {
        setIntegrations(integrationsMap);
        updateUnsavedConfigs(AdminConfigTypes.INTEGRATIONS);
    }

    const registerIntegrationSecret = async (name: string) => {
        setIsRegisteringSecrets(name);
        const secrets = { client_id: getClientSecret(name, "client_id"),
                          client_secret: getClientSecret(name, "client_secret"),
                          integration: name,
                          tenant_id : getClientSecret(name, "tenant_id"), 
                        }

        const result = await registerIntegrationSecrets(secrets);

        if (result.success) {
            setSecretsHasChanges((changed) => changed.filter((provider) => provider !== name));
            toast("Successfully registered connector secrets");
        } else {
            alert("Unable to register connector secrets at this time. Please try again later.");
        }

        setIsRegisteringSecrets("");
    }

    const getLabel = (integration: string) => {
        return integration === integrationProviders.Microsoft ? "Office 365" :  capitalize(integration);
    }

    const toggleIntegrationAvailability = (providerKey: string, integrationId: string) => {
        if (!integrations) return;
        // Create a shallow copy of the integrations map
        const updatedIntegrations = { ...integrations };
        const provider = providerKey as IntegrationProviders;
        // Update the list for the specified provider by toggling the isAvailable property for the matching integration
        updatedIntegrations[provider] = updatedIntegrations[provider]?.map(integration =>
                                                        integration.id === integrationId
                                                            ? { ...integration, isAvailable: !integration.isAvailable }
                                                            : integration
                                                        );
        handleUpdateIntegrations(updatedIntegrations);
      };

    const getClientSecret = (name: string, key: keyof IntegrationSecrets) => {
        const secrets = integrationSecrets[name as IntegrationProviders];
        return secrets ? secrets[key] ?? "" : "";    
    }

    return (
        <>
            {featureFlags.webSearch && (
                <WebSearchIntegration
                    config={webSearchConfig}
                    setConfig={setWebSearchConfig}
                    updateUnsavedConfigs={() => updateUnsavedConfigs(AdminConfigTypes.WEB_SEARCH)}
                />
            )}

            {!integrations && connectorsLoading && (
                <p role="status" className="text-sm text-[--text-secondary]">Loading connectors…</p>
            )}

            {integrations && (
                <div className="rounded-xl border border-[--border-subtle] bg-[--bg-raised] p-5">
                    <h3 className="mb-1 text-sm font-semibold text-[--text-primary]">OAuth Connectors</h3>
                    <p className="mb-4 text-xs leading-relaxed text-[--text-secondary]">
                        Configure OAuth connectors for services such as Google Drive and Microsoft OneDrive.
                    </p>
                    <div className="flex flex-col gap-3">
                        {Object.entries(integrations).map(([name, integrationList]) => {
                            const provider = name as IntegrationProviders;
                            const providerName = capitalize(name);
                            const secretsChanged = secretsHasChanges.includes(name);
                            const clientId = getClientSecret(name, "client_id");
                            const clientSecret = getClientSecret(name, "client_secret");

                            return (
                                <ConnectorProviderSection
                                    key={name}
                                    name={providerName}
                                    configured={!!integrationSecrets[provider]}
                                >
                                    <InputsMap
                                        id={`${name}-connector`}
                                        obscure={true}
                                        inputs={[
                                            { label: 'Tenant ID', key: 'tenant_id', placeholder: `${providerName} Tenant or Project ID` },
                                            { label: 'Client ID', key: 'client_id', placeholder: `${providerName} Client ID` },
                                            ...(secretsChanged ? [
                                                { label: 'Client Secret', key: 'client_secret', placeholder: `${providerName} Client Secret` },
                                            ] : []),
                                        ]}
                                        state={{
                                            tenant_id: getClientSecret(name, "tenant_id"),
                                            client_id: clientId,
                                            ...(secretsChanged ? { client_secret: clientSecret } : {}),
                                        }}
                                        inputChanged={(key, value) => {
                                            const updated = { ...integrationSecrets[provider], [key]: value };
                                            setIntegrationSecrets({ ...integrationSecrets, [name]: updated });
                                            if (!secretsChanged) setSecretsHasChanges([...secretsHasChanges, name]);
                                        }}
                                    />

                                    {secretsChanged && (
                                        <button
                                            type="button"
                                            disabled={!!isRegisteringSecrets}
                                            className={`${connectorActionClass} mt-3`}
                                            onClick={() => registerIntegrationSecret(name)}
                                        >
                                            {isRegisteringSecrets === name ? "Registering..." : "Register Connector"}
                                        </button>
                                    )}

                                    {provider === integrationProviders.Microsoft && (
                                        <div className="mt-6 flex flex-col gap-2">
                                            <label className="flex cursor-pointer items-center gap-3 text-sm font-medium text-[--text-primary]">
                                                <input
                                                    type="checkbox"
                                                    checked={azureAdminConsentProvided}
                                                    onChange={(e) => setAzureAdminConsentProvided(e.target.checked)}
                                                    className="h-4 w-4 rounded border-[--border-subtle] accent-[--accent]"
                                                />
                                                Admin consent is being provided in Azure for this connector
                                            </label>
                                            <p className="ml-7 text-xs text-[--text-secondary]">
                                                Enable this if you have configured admin consent for this application in Microsoft Entra ID (formerly Azure AD). This allows users to connect without requiring individual consent prompts.
                                            </p>
                                        </div>
                                    )}

                                    <div className="mt-4 flex flex-col divide-y divide-[--border-subtle]">
                                        {integrationList.map((integration) => {
                                            const connectorName = `${getLabel(name)} ${integration.name}`;
                                            return (
                                                <div id={integration.id} key={integration.id} className="flex flex-wrap items-start justify-between gap-2 py-3">
                                                    <div className="min-w-0 flex-1">
                                                        <div className="mb-1 flex items-center gap-2 text-sm font-semibold text-[--text-primary]">
                                                            {integration.isAvailable && <IconCheck size={18} className="text-green-500" aria-hidden="true" />}
                                                            {translateIntegrationIcon(integration.id)}
                                                            <span>{connectorName}</span>
                                                        </div>
                                                        <p className="text-sm text-[--text-secondary]">{integration.description}</p>
                                                    </div>

                                                    {clientId && clientSecret && (
                                                        <button
                                                            type="button"
                                                            className={connectorActionClass}
                                                            onClick={() => toggleIntegrationAvailability(name, integration.id)}
                                                            title={`${integration.isAvailable ? 'Remove support for' : 'Support'} ${connectorName} connector`}
                                                        >
                                                            {integration.isAvailable
                                                                ? <IconX size={16} className="text-[--text-error]" aria-hidden="true" />
                                                                : <IconPlus size={16} className="text-[--accent]" aria-hidden="true" />}
                                                            {integration.isAvailable ? 'Remove Support' : 'Support'}
                                                        </button>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>
                                </ConnectorProviderSection>
                            );
                        })}
                    </div>
                </div>
            )}
        </>
    );
};
