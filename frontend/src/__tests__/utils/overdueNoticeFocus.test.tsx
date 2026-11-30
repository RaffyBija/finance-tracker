import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BaseModal from '../../components/layout/ModalBase';
import OverdueNotice from '../../components/dashboard/OverdueNotice';

const state = vi.hoisted(() => ({ overdue: [{}] as unknown[], open: () => {} }));
vi.mock('../../hooks/useOverdueEntries', () => ({ useOverdueEntries: () => state.overdue }));
vi.mock('../../components/due/DueReviewProvider', () => ({
  useDueReview: () => ({ openDueEntries: () => state.open() }),
}));

function Harness({ onClose }: { onClose: () => void }) {
  const [due, setDue] = useState(false);
  useEffect(() => { state.open = () => setDue(true); }, []);
  return (
    <>
      <BaseModal isOpen title="Simulatore" onClose={onClose}>
        <div><OverdueNotice /></div>
      </BaseModal>
      {due && (
        // Registrazione: il popup si chiude e l'avviso sparisce.
        <BaseModal isOpen title="Scadenze" onClose={() => setDue(false)}>
          <button type="button" onClick={() => { state.overdue = []; setDue(false); }}>Conferma</button>
        </BaseModal>
      )}
    </>
  );
}

describe('OverdueNotice dentro un modale', () => {
  afterEach(cleanup);

  it('dopo la registrazione il focus resta sul modale ed Esc funziona ancora', () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as never;
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    const simulator = screen.getByRole('dialog', { name: 'Simulatore' });
    const register = screen.getByText('Registra');

    act(() => register.focus());
    fireEvent.click(register);
    fireEvent.click(screen.getByText('Conferma'));

    expect(screen.queryByText('Registra')).toBeNull();
    expect(document.activeElement).toBe(simulator);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});
