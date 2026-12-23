import { Dialog } from '@base-ui/react/dialog';
import { Qr } from '../../ui/Ticket';
import { Icon } from '../../components/Icon';

export type Shown = { code: string; section: string; row: string; seat: number; name: string };

/**
 * The code full screen, for the door. A code this long only scans reliably once it fills about a sixth of the
 * camera's width, so it gets the whole window, on white, with the seat in large numbers.
 */
export function CodeDialog({ shown, onClose }: { shown: Shown | null; onClose: () => void }) {
  return (
    <Dialog.Root open={shown !== null} onOpenChange={(o) => { if (!o) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Popup className="cd">
          {shown && (
            <>
              <div className="cd-head">
                <Dialog.Title className="cd-title">{shown.name}</Dialog.Title>
                <Dialog.Close className="cd-x">
                  <Icon name="close" />
                  Close
                </Dialog.Close>
              </div>
              <div className="cd-code">
                <Qr text={shown.code} label={`Entry code for ${shown.name}`} />
              </div>
              <dl className="cd-seat">
                {([['Section', shown.section.replace(/^Floor /, '')], ['Row', shown.row], ['Seat', shown.seat]] as const).map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd className="num">{v}</dd>
                  </div>
                ))}
              </dl>
              <Dialog.Description className="cd-say">Turn your brightness up.</Dialog.Description>
            </>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
