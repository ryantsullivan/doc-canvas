import { useEffect, useId, useState } from 'react';
import { Button } from '@canvas/design';
import { ROUTES, type RuleOffer as Offer } from '@doc-canvas/core';
import { useSession } from '../../editor/Editor';
import { announce } from '../../lib/announce';
import { notify } from '../../lib/notice';
import { openLink } from '../navigation/links/openLink';
import { useDocMeta } from '../suggestions/hooks';

/** Claude asks whether it should write by a rule from now on. Nothing is kept without a yes. */
export function RuleOffer() {
  const [offer] = useDocMeta('ruleOffer', null);
  return offer ? <Card key={offer.id} offer={offer} /> : null;
}

/** The longest rule that the program keeps. */
const LONGEST = 240;

function Card({ offer }: { offer: Offer }) {
  const { path } = useSession();
  const [rule, setRule] = useState(offer.rule);
  const [busy, setBusy] = useState(false);
  const id = useId();

  useEffect(() => announce(`The AI offers a rule for how it writes: ${offer.rule}`), [offer.rule]);

  const answer = async (action: 'agree' | 'refuse') => {
    setBusy(true);
    try {
      const response = await fetch(ROUTES.rule, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: offer.id, action, rule }),
      });
      if (!response.ok) {
        const { error } = (await response.json().catch(() => ({}))) as { error?: string };
        return notify(error ?? 'That did not work. Try again.');
      }
      const { file } = (await response.json()) as { file: string };
      if (action === 'refuse') announce('The AI will not follow that rule.');
      else
        notify(`The AI will follow it from now on. It is in ${file}.`, {
          label: 'Open',
          run: () => openLink(path, `/${file}`),
        });
    } catch {
      notify('The canvas could not be reached. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="dc-rule" aria-labelledby={id}>
      <h2 id={id}>Should the AI write by this rule?</h2>
      <textarea
        aria-label="The rule"
        value={rule}
        rows={2}
        maxLength={LONGEST}
        onChange={(e) => setRule(e.target.value.replace(/\n/g, ' '))}
      />
      <p>{offer.why}</p>
      <div className="dc-rule-actions">
        <Button
          size="sm"
          variant="primary"
          disabled={busy || !rule.trim()}
          onClick={() => void answer('agree')}
        >
          Yes, in every document
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void answer('refuse')}>
          No
        </Button>
      </div>
    </section>
  );
}
