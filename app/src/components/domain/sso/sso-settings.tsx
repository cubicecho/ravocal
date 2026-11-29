import { useMutation, useQuery } from '@apollo/client';
import { useState } from 'react';
import type { SsoSetupQuery } from '@/__generated__/graphql.js';
import { CardLayout } from '@/components/card-layout';
import { ConfirmButton } from '@/components/confirm-button';
import { PairSsoForm } from '@/components/domain/sso/pair-sso-form';
import { SettingRow } from '@/components/setting-row';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { describeError } from '@/lib/error-message';
import { describePairingError, SSO_SETUP, SsoSource, UNPAIR_SSO } from '@/lib/sso';

/** What Settings asks again after a change here: this card, and the providers under Connected accounts. */
const REFETCH = ['SsoSetup', 'Settings'];

type SetupProvider = SsoSetupQuery['ssoSetup']['providers'][number];

/** What one provider's row needs from the card. */
interface ProviderRowProps {
  provider: SetupProvider;
  /** Whether any unpairing is running. */
  busy: boolean;
  /** Whether this provider's unpairing is the one running. */
  unpairing: boolean;
  onUnpair: (provider: SetupProvider) => void;
}

/**
 * One OIDC provider: where it came from, and an Unpair for a paired one. The environment's is changed there.
 *
 * @param props - The provider, and what its button does.
 * @returns The row.
 */
function ProviderRow({ provider, busy, unpairing, onUnpair }: ProviderRowProps) {
  if (provider.source === SsoSource.Env) {
    return (
      <SettingRow
        title={provider.name}
        description={
          <>
            Set by <code className="font-mono text-xs">OIDC_ISSUER</code> in the server's environment, so it is changed
            there. Its redirect URI is <code className="font-mono text-xs break-all">{provider.redirectUri}</code>.
          </>
        }
        actionSlot={<Badge variant="outline">Environment</Badge>}
      />
    );
  }
  return (
    <SettingRow
      title={provider.name}
      description={provider.issuer ? `Paired with ${provider.issuer}.` : 'Paired.'}
      actionSlot={
        <ConfirmButton
          size="sm"
          disabled={busy && unpairing === false}
          loading={unpairing}
          loadingLabel="Unpairing…"
          title={`Unpair ${provider.name}?`}
          description={`Its button leaves the login page, and Ravocal's client is deleted at ${provider.name}. Accounts stay, and can sign in another way.`}
          confirmLabel="Unpair"
          onConfirm={() => onUnpair(provider)}
          content="Unpair"
        />
      }
    />
  );
}

/**
 * Settings' "Single sign-on" card, for the admin: the OIDC providers the login page offers, with an Unpair for each
 * paired one and a form to pair another from a setup URL. A provider set in the server's environment is listed, but
 * changed there. Google and Facebook are not here: they are set in the environment alone.
 *
 * @returns The card, or nothing until the setup has loaded.
 */
export function SsoSettings() {
  const { data, error } = useQuery(SSO_SETUP);
  const [pairedName, setPairedName] = useState<string | null>(null);
  // The provider whose Unpair was confirmed last.
  const [pending, setPending] = useState<SetupProvider | null>(null);
  const [unpairSso, unpairing] = useMutation(UNPAIR_SSO, {
    refetchQueries: REFETCH,
    awaitRefetchQueries: true,
    // Drawn from `unpairing.error` above the rows.
    onError: () => {},
  });
  const setup = data?.ssoSetup;
  if (setup === undefined) {
    return error ? (
      <Alert variant="destructive" title="Couldn't load single sign-on" description={describeError(error)} />
    ) : null;
  }
  const { providers, maxProviders } = setup;
  const pairedCount = providers.filter((provider) => provider.source === SsoSource.Paired).length;
  const isFull = pairedCount >= maxProviders;
  const problem = unpairing.error
    ? describePairingError(unpairing.error, `Couldn't unpair ${pending?.name ?? 'the provider'}`)
    : null;

  return (
    <CardLayout
      title="Single sign-on"
      level={2}
      description="OpenID Connect providers people can sign in with, offered on the login page to everyone. Each one can sign in to any account whose address it vouches for, so pair only providers you trust."
      contentSlot={
        <>
          {problem && <Alert variant="destructive" title={problem.title} description={problem.description} />}
          {pairedName !== null && (
            <Alert
              variant="info"
              title={`${pairedName} is paired`}
              description={`Its button is on the login page. Sign in with ${pairedName} using your address to use it yourself.`}
            />
          )}
          {providers.length === 0 && <p className="text-sm text-foreground/60">None is set up yet.</p>}
          {providers.map((provider) => (
            <ProviderRow
              key={provider.providerId}
              provider={provider}
              busy={unpairing.loading}
              unpairing={unpairing.loading && pending?.providerId === provider.providerId}
              onUnpair={(chosen) => {
                setPairedName(null);
                setPending(chosen);
                void unpairSso({ variables: { providerId: chosen.providerId } });
              }}
            />
          ))}
          {isFull ? (
            <p className="text-sm text-foreground/60">
              {`At most ${maxProviders} providers can be paired. Unpair one to pair another.`}
            </p>
          ) : (
            <>
              <p className="text-sm text-foreground/60">
                Paste the setup URL a provider's admin made for Ravocal, and its button appears on the login page.
              </p>
              <PairSsoForm
                refetchQueries={REFETCH}
                knownProviderIds={providers.map((provider) => provider.providerId)}
                onPaired={setPairedName}
              />
            </>
          )}
        </>
      }
    />
  );
}
