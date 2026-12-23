import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { Menu } from '@base-ui/react/menu';
import { Popover } from '@base-ui/react/popover';
import { Dialog } from '@base-ui/react/dialog';
import { Flag } from '../ui/Flag';
import { SIGNALS, type Signal } from '../ui/signals';
import { setLights, useLights } from '../ui/lights';
import { signOut, useAuth, withUser } from '../lib/auth';
import { api } from '../lib/api';
import { setSound, useSound } from '../lib/sound';
import { REPO_URL } from './Header';
import { Icon } from './Icon';

/*
 * The header's menus, popover and dialog. They load after the first paint (see Header.tsx): the page draws without
 * them, and the buttons standing in for them open the real thing as soon as it arrives.
 */

/** The flag is a button: it says what it means at sea and here, and leads to all of them. */
export function FlagMenu({ flag, open }: { flag: Signal; open?: boolean }) {
  const [all, setAll] = useState(false);
  return (
    <>
      <Popover.Root defaultOpen={open}>
        <Popover.Trigger className="hd-flag" aria-label={`Flag ${flag}: what it means`}>
          <span className="hoist hd-hoist">
            <Flag code={flag} />
          </span>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner sideOffset={8} align="start" className="om-pos">
            <Popover.Popup className="om-pop fm">
              <Popover.Title className="fm-title">Flag {flag}</Popover.Title>
              <Popover.Description render={<div />} className="fm-say">
                <p className="fm-sea">“{SIGNALS[flag].says}”</p>
                <p>Here: {SIGNALS[flag].here.toLowerCase()}.</p>
              </Popover.Description>
              <Popover.Close className="fm-all" onClick={() => setAll(true)}>
                All the flags
              </Popover.Close>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      <FlagsDialog open={all} onOpenChange={setAll} />
    </>
  );
}

/** Every flag this site flies, from the International Code of Signals. */
export function FlagsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="dlg-back" />
        <Dialog.Popup className="dlg fd">
          <div className="dlg-head">
            <Dialog.Title className="dlg-title">The flags</Dialog.Title>
            <Dialog.Close className="dlg-x" aria-label="Close">
              <Icon name="close" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="fd-intro">
            Ships in harbour talk with signal flags, and so does this site. One flies at a time: in the header, on the tab and, where there is one, from the mast.
          </Dialog.Description>
          <ul className="fd-list">
            {(Object.keys(SIGNALS) as Signal[]).map((s) => (
              <li key={s}>
                <span className="hoist fd-hoist">
                  <Flag code={s} />
                </span>
                <div>
                  <b>Flag {s}</b>
                  <p className="fd-sea">“{SIGNALS[s].says}”</p>
                  <p>Here: {SIGNALS[s].here.toLowerCase()}.</p>
                </div>
              </li>
            ))}
          </ul>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Who you are, and where your tickets are. Nobody is asked to sign in anywhere else. */
export function AccountMenu({ open }: { open?: boolean }) {
  const auth = useAuth();
  const sound = useSound();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const guest = !auth || auth.user.guest;
  const leave = () => {
    signOut();
    if (pathname === '/seats' || pathname === '/queue') navigate('/');
  };
  return (
    <Menu.Root defaultOpen={open}>
      <Menu.Trigger className="om-trigger hd-account">
        My tickets
        <Icon name="chevron" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={8} align="end" className="om-pos">
          <Menu.Popup className="om-pop">
            <Who />
            <Menu.LinkItem className="om-item" render={<Link to="/tickets" />}>
              My tickets
            </Menu.LinkItem>
            {guest ? (
              <Menu.LinkItem className="om-item" render={<Link to="/signup" state={{ from: pathname }} />}>
                Save my account
              </Menu.LinkItem>
            ) : (
              <>
                <Menu.Item className="om-item" onClick={leave}>
                  Sign out
                </Menu.Item>
                <Menu.Item className="om-item" onClick={() => void everywhere(leave)}>
                  Sign out everywhere
                </Menu.Item>
              </>
            )}
            <SoundItem on={sound} />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** The first line, not clickable: a guest, or the account's email and id (admins are granted by id). */
function Who() {
  const auth = useAuth();
  if (!auth || auth.user.guest) return <p className="om-who">You’re a guest</p>;
  return (
    <div className="om-who">
      <p>{auth.user.email}</p>
      <p className="om-id">
        User id <code>{auth.user.id}</code>
      </p>
    </div>
  );
}

/** Ends every session of this account, on every device, then this one. */
async function everywhere(leave: () => void) {
  try {
    await withUser((token) => api.signoutEverywhere(token));
  } finally {
    leave();
  }
}

/** A switch inside a menu: a checkbox item, drawn as the same squash switch. */
function SoundItem({ on, label = 'Sound' }: { on: boolean; label?: string }) {
  return (
    <Menu.CheckboxItem className="om-item om-switch" checked={on} onCheckedChange={setSound} closeOnClick={false}>
      {label}
      <SwitchLook on={on} />
    </Menu.CheckboxItem>
  );
}
function SwitchLook({ on }: { on: boolean }) {
  return (
    <span className="sq-track" data-checked={on ? '' : undefined} aria-hidden>
      <span className="sq-thumb" data-checked={on ? '' : undefined} data-unchecked={on ? undefined : ''}>
        <i />
      </span>
    </span>
  );
}

/** Below 600 px: the flag, the wordmark and Menu. */
export function PhoneMenu({ open }: { open?: boolean }) {
  const auth = useAuth();
  const sound = useSound();
  const lights = useLights();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const guest = !auth || auth.user.guest;
  return (
    <Menu.Root defaultOpen={open}>
      <Menu.Trigger className="om-trigger hd-menu">Menu</Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={8} align="end" className="om-pos">
          <Menu.Popup className="om-pop">
            <Who />
            <Menu.LinkItem className="om-item" render={<Link to="/ops" />}>
              Live ops
            </Menu.LinkItem>
            <Menu.LinkItem className="om-item" render={<Link to="/tickets" />}>
              My tickets
            </Menu.LinkItem>
            {guest ? (
              <Menu.LinkItem className="om-item" render={<Link to="/signup" state={{ from: pathname }} />}>
                Save my account
              </Menu.LinkItem>
            ) : (
              <Menu.Item
                className="om-item"
                onClick={() => {
                  signOut();
                  if (pathname === '/seats' || pathname === '/queue') navigate('/');
                }}
              >
                Sign out
              </Menu.Item>
            )}
            <Menu.LinkItem className="om-item" href={REPO_URL}>
              Source code
            </Menu.LinkItem>
            <Menu.CheckboxItem className="om-item om-switch" checked={lights === 'up'} onCheckedChange={setLights} closeOnClick={false}>
              House lights
              <SwitchLook on={lights === 'up'} />
            </Menu.CheckboxItem>
            <SoundItem on={sound} />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
