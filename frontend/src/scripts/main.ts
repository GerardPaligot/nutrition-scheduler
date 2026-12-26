import { api, ApiError, type Session, type HouseholdMember } from './api';
import { hideDevices, showDevices } from './devices';
import { hideShopping, showShopping } from './shopping';
import { hideCooking, showCooking } from './cooking';
import { hidePlanner, showPlanner } from './planner';
import { hideRecipeViews, showRecipeRoute } from './recipes';

const notice = document.querySelector<HTMLElement>('#notice')!;
const pairView = document.querySelector<HTMLElement>('#pair-view')!;
const appView = document.querySelector<HTMLElement>('#app-view')!;
const pair = document.querySelector<HTMLFormElement>('#pair')!;
let session: Session | undefined;
let routeVersion = 0;
const householdView = document.querySelector<HTMLElement>('#household-view')!;
const tabs = [...document.querySelectorAll<HTMLAnchorElement>('#sections a')];

const memberList = document.querySelector<HTMLUListElement>('#member-list')!;
const emptyMembers = document.querySelector<HTMLElement>('#empty-members')!;
const memberForm = document.querySelector<HTMLFormElement>('#member-form')!;
const memberName = memberForm.querySelector<HTMLInputElement>('[name=name]')!;
const memberRole = memberForm.querySelector<HTMLSelectElement>('[name=role]')!;
const memberSave = memberForm.querySelector<HTMLButtonElement>('[type=submit]')!;
const memberCancel = document.querySelector<HTMLButtonElement>('#cancel-member')!;
let editingMember: number | undefined;

function showNotice(message = '') {
  notice.textContent = message;
  notice.hidden = !message;
}

function showSession(next?: Session) {
  session = next;
  pairView.hidden = Boolean(next);
  appView.hidden = !next;
  document.querySelector('#household-name')!.textContent = next?.householdName ?? '';
  clearMemberForm();
  memberList.replaceChildren();
  showRoute();
}

function messageFor(error: unknown) {
  return error instanceof ApiError ? error.message : 'The server is unavailable. Try again.';
}

function showFault(error: unknown) {
  if (error instanceof ApiError && error.status === 401) showSession();
  showNotice(messageFor(error));
}

function navigate(route: string) {
  if (location.hash === `#${route}`) showRoute();
  else location.hash = route;
}

function showRoute() {
  const currentSession = session;
  const requestVersion = ++routeVersion;
  const route = location.hash.slice(1) || 'recipes';
  const current = () => currentSession === session && requestVersion === routeVersion;
  const onError = (error: unknown) => { if (current()) showFault(error); };
  hideRecipeViews();
  hidePlanner();
  hideCooking();
  hideShopping();
  hideDevices();
  householdView.hidden = true;
  if (!currentSession) return;
  showNotice();
  const section = route.split('/')[0];
  tabs.forEach((tab) => {
    if (tab.hash === `#${section}`) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  });
  if (route === 'household') {
    clearMemberForm();
    memberList.replaceChildren();
    householdView.hidden = false;
    void loadMembers().catch(onError);
    if (currentSession.managesDevices) {
      void showDevices({ current, csrfToken: currentSession.csrfToken, showFault: onError }).catch(onError);
    }
  } else if (section === 'shopping') {
    void showShopping(route, { current, navigate }).catch(onError);
  } else if (section === 'cooking') {
    void showCooking(route, { current, csrfToken: currentSession.csrfToken, navigate, showFault: onError }).catch(onError);
  } else if (section === 'planner') {
    void showPlanner(route, { current, csrfToken: currentSession.csrfToken, showFault: onError }).catch(onError);
  } else {
    void showRecipeRoute(route, {
      csrfToken: currentSession.csrfToken, current, navigate, showNotice, showFault: onError,
    }).catch(onError);
  }
}

window.addEventListener('hashchange', () => {
  if (!offerPairing()) showRoute();
});

// The setup link holds a key. Take it out of the address, and let the user confirm, even on a paired device.
function offerPairing() {
  const key = location.hash.match(/^#pair\/([\w-]+)$/)?.[1];
  if (!key) return false;
  history.replaceState(null, '', location.pathname);
  showSession();
  showNotice();
  pair.querySelector<HTMLInputElement>('[name=key]')!.value = key;
  return true;
}

function clearMemberForm() {
  editingMember = undefined;
  memberForm.reset();
  memberSave.textContent = 'Add member';
  memberCancel.hidden = true;
}

async function loadMembers() {
  const current = session;
  const members = await api<HouseholdMember[]>('/members');
  if (session !== current) return;
  emptyMembers.hidden = members.length > 0;
  memberList.replaceChildren(...members.map((member) => {
    const row = document.createElement('li');
    const name = document.createElement('span');
    const tag = document.createElement('span');
    const edit = document.createElement('button');
    name.textContent = member.name;
    tag.className = 'muted';
    tag.textContent = member.role === 'ADULT' ? 'Adult' : 'Child';
    edit.type = 'button';
    edit.className = 'secondary';
    edit.textContent = 'Edit';
    edit.setAttribute('aria-label', `Edit ${member.name}`);
    edit.addEventListener('click', () => {
      showNotice();
      editingMember = member.id;
      memberName.value = member.name;
      memberRole.value = member.role;
      memberSave.textContent = 'Save member';
      memberCancel.hidden = false;
      memberName.focus();
    });
    row.append(name, tag, edit);
    return row;
  }));
}

memberCancel.addEventListener('click', clearMemberForm);
memberForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const id = editingMember;
  const current = session;
  if (!current) return;
  const body = { name: memberName.value, role: memberRole.value };
  memberSave.disabled = true;
  showNotice();
  try {
    await api(id === undefined ? '/members' : `/members/${id}`, id === undefined ? 'POST' : 'PUT',
      body, current.csrfToken);
    if (session !== current) return;
    clearMemberForm();
    await loadMembers();
  } catch (error) {
    if (session === current) showFault(error);
  } finally {
    memberSave.disabled = false;
  }
});

pair.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = pair.querySelector('button')!;
  button.disabled = true;
  showNotice();
  try {
    showSession(await api<Session>('/pair', 'POST', Object.fromEntries(new FormData(pair))));
    pair.reset();
  } catch (error) {
    showNotice(messageFor(error));
  } finally {
    button.disabled = false;
  }
});

if (!offerPairing()) {
  api<Session>('/session').then(showSession).catch((error) => {
    showSession();
    if (!(error instanceof ApiError && error.status === 401)) showNotice(messageFor(error));
  });
}
