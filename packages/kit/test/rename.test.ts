import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  existingUses,
  loneStyleFor,
  pluralize,
  renameInText,
  renamePath,
  renameRule,
  renameToken,
  splitWords,
} from '../src/rename.ts';

describe('splitWords', () => {
  it('splits every case style', () => {
    expect(splitWords('fooBar')).toEqual(['foo', 'Bar']);
    expect(splitWords('XMLHttpRequest')).toEqual(['XML', 'Http', 'Request']);
    expect(splitWords('user_profile-id')).toEqual(['user', 'profile', 'id']);
    expect(splitWords('Foo Bar')).toEqual(['Foo', 'Bar']);
    expect(splitWords('base64Encode')).toEqual(['base', '64', 'Encode']);
  });
});

describe('renameToken', () => {
  const one = renameRule('user', 'account');
  const cases: [string, string | null][] = [
    ['user', 'account'],
    ['User', 'Account'],
    ['USER', 'ACCOUNT'],
    ['getUser', 'getAccount'],
    ['userName', 'accountName'],
    ['user_name', 'account_name'],
    ['USER_NAME', 'ACCOUNT_NAME'],
    ['user-name', 'account-name'],
    ['users', 'accounts'],
    ['Users', 'Accounts'],
    ['USERS', 'ACCOUNTS'],
    ['_userId', '_accountId'],
    ['username', null],
    ['superuser', null],
    ['user2fa', 'account2fa'],
  ];
  for (const [from, to] of cases)
    it(`user → account: ${from}`, () => expect(renameToken(from, one)).toBe(to));

  const two = renameRule('user profile', 'account');
  const twoCases: [string, string | null][] = [
    ['userProfile', 'account'],
    ['UserProfileCard', 'AccountCard'],
    ['USER_PROFILE_ID', 'ACCOUNT_ID'],
    ['user-profile', 'account'],
    ['getUserProfiles', 'getAccounts'],
    ['user_profileCard', 'accountCard'],
    ['userAndProfile', null],
  ];
  for (const [from, to] of twoCases)
    it(`user profile → account: ${from}`, () => expect(renameToken(from, two)).toBe(to));

  const grow = renameRule('user', 'accountHolder');
  const growCases: [string, string][] = [
    ['user', 'accountHolder'],
    ['User', 'AccountHolder'],
    ['USER', 'ACCOUNT_HOLDER'],
    ['getUser', 'getAccountHolder'],
    ['user_id', 'account_holder_id'],
    ['userId', 'accountHolderId'],
    ['users', 'accountHolders'],
    ['USER_ID', 'ACCOUNT_HOLDER_ID'],
    ['user-card', 'account-holder-card'],
  ];
  for (const [from, to] of growCases)
    it(`user → accountHolder: ${from}`, () => expect(renameToken(from, grow)).toBe(to));

  it('grows a lone name in the style of the file language', () => {
    expect(renameToken('user', { ...grow, loneStyle: loneStyleFor('app/models.py') })).toBe(
      'account_holder',
    );
    expect(renameToken('user', { ...grow, loneStyle: loneStyleFor('styles/app.css') })).toBe(
      'account-holder',
    );
    expect(renameToken('user', { ...grow, loneStyle: loneStyleFor('src/app.ts') })).toBe(
      'accountHolder',
    );
  });

  it('can leave plurals alone', () => {
    expect(renameToken('users', renameRule('user', 'account', false))).toBeNull();
  });

  it('pluralizes common endings', () => {
    expect(['box', 'class', 'city', 'day', 'match'].map(pluralize)).toEqual([
      'boxes',
      'classes',
      'cities',
      'days',
      'matches',
    ]);
  });
});

describe('renameInText and renamePath', () => {
  it('renames in code and reports each distinct change', () => {
    const src =
      'const userName = getUser(USER_ID);\n// the user card\nimport UserCard from "./user-card";\nlet username = "x";\n';
    const r = renameInText(src, renameRule('user', 'account'));
    expect(r.text).toBe(
      'const accountName = getAccount(ACCOUNT_ID);\n// the account card\nimport AccountCard from "./account-card";\nlet username = "x";\n',
    );
    expect(r.count).toBe(6);
    expect([...r.changes.keys()]).toEqual([
      'userName',
      'getUser',
      'USER_ID',
      'user',
      'UserCard',
      'user-card',
    ]);
  });

  it('renames path segments and keeps extensions', () => {
    expect(
      renamePath('src/components/UserCard/user-card.test.tsx', renameRule('user', 'account')),
    ).toBe('src/components/AccountCard/account-card.test.tsx');
  });

  it('counts existing uses of the new name', () => {
    expect(existingUses('accountId and getAccount', renameRule('user', 'account'))).toBe(2);
  });

  it('round-trips names of the same length when the new name was not there (property)', () => {
    const word = fc.stringMatching(/^[a-z]{3,8}$/);
    const style = fc.constantFrom('camel', 'pascal', 'snake', 'screaming', 'kebab');
    const shape = (ws: string[], s: string) => {
      const cap = (w: string) => w[0]!.toUpperCase() + w.slice(1);
      if (s === 'camel') return ws[0]! + ws.slice(1).map(cap).join('');
      if (s === 'pascal') return ws.map(cap).join('');
      if (s === 'snake') return ws.join('_');
      if (s === 'screaming') return ws.join('_').toUpperCase();
      return ws.join('-');
    };
    fc.assert(
      fc.property(
        fc
          .integer({ min: 1, max: 3 })
          .chain((n) =>
            fc.tuple(
              fc.array(word, { minLength: n, maxLength: n }),
              fc.array(word, { minLength: n, maxLength: n }),
            ),
          ),
        fc.array(
          fc.tuple(fc.array(word, { maxLength: 2 }), style, fc.array(word, { maxLength: 2 })),
          { minLength: 1, maxLength: 6 },
        ),
        ([from, to], uses) => {
          // (Collapsing two words into one loses which style they had, so lengths match here.)
          const all = new Set([...from, ...to]);
          // Distinct words, and no plural look-alikes, so the inverse is unambiguous.
          fc.pre(all.size === from.length + to.length);
          fc.pre(
            [...all].every(
              (w) => ![...all].some((x) => x !== w && (x.startsWith(w) || pluralize(w) === x)),
            ),
          );
          fc.pre(
            uses.every(([a, , b]) =>
              [...a, ...b].every(
                (w) => !all.has(w) && ![...all].some((x) => w.includes(x) || x.includes(w)),
              ),
            ),
          );
          const text = uses.map(([pre, s, post]) => shape([...pre, ...from, ...post], s)).join(' ');
          const there = renameInText(text, renameRule(shape(from, 'snake'), shape(to, 'camel')));
          expect(there.count).toBe(uses.length);
          const back = renameInText(
            there.text,
            renameRule(shape(to, 'snake'), shape(from, 'camel')),
          );
          expect(back.text).toBe(text);
        },
      ),
      { numRuns: 300 },
    );
  });
});
