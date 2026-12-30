import { describe, expect, it } from 'vitest';
import {
  classifyArgv,
  classifyShell,
  type EffectClass,
  maxEffect,
  needsConfirmation,
} from '../src/effects.ts';
import { classifyPowerShell } from '../src/powershell.ts';

const TABLE: [string, EffectClass][] = [
  // git
  ['git status --porcelain', 'read'],
  ['git log --oneline -n 5', 'read'],
  ['git diff HEAD~1', 'read'],
  ['git show HEAD:package.json', 'read'],
  ['git rev-parse --abbrev-ref HEAD', 'read'],
  ['git describe --tags --abbrev=0', 'read'],
  ['git branch', 'read'],
  ['git branch -a', 'read'],
  ['git branch feature/x', 'local-write'],
  ['git branch -D old', 'local-write'],
  ['git tag', 'read'],
  ['git tag -l "v*"', 'read'],
  ['git tag -n v1.2.3', 'read'],
  ['git tag -n3 v1.2.3', 'read'],
  ['git tag --points-at HEAD', 'read'],
  ['git tag -v v1.2.3', 'read'],
  ['git branch --contains main', 'read'],
  ['git branch --merged main', 'read'],
  ['git branch -d --merged main', 'local-write'],
  ['git tag -d v1.2.3', 'local-write'],
  ['git tag v1.2.3', 'local-write'],
  ['git remote -v', 'read'],
  ['git remote add upstream https://example.com/r.git', 'local-write'],
  ['git config --get user.name', 'read'],
  ['git config user.name "A B"', 'local-write'],
  ['git fetch origin', 'read'],
  ['git add -A', 'local-write'],
  ['git commit -m "x"', 'local-write'],
  ['git checkout -b feat', 'local-write'],
  ['git switch main', 'local-write'],
  ['git merge feat', 'local-write'],
  ['git rebase main', 'local-write'],
  ['git reset --hard HEAD~1', 'local-write'],
  ['git stash', 'local-write'],
  ['git stash list', 'read'],
  ['git pull --rebase', 'local-write'],
  ['git clone https://example.com/r.git', 'local-write'],
  ['git push', 'external'],
  ['git push --follow-tags origin main', 'external'],
  ['git -C sub push', 'external'],
  // package managers
  ['npm install', 'local-write'],
  ['npm i -D vitest', 'local-write'],
  ['npm ci', 'local-write'],
  ['npm test', 'local-write'],
  ['npm run build', 'local-write'],
  ['npm run deploy', 'external'],
  ['npm run release:prod', 'external'],
  ['npm publish', 'external'],
  ['npm publish --access public', 'external'],
  ['npm view react version', 'read'],
  ['npm ls --depth=0', 'read'],
  ['npm outdated', 'read'],
  ['npm audit', 'read'],
  ['npm version patch --no-git-tag-version', 'local-write'],
  ['npm login', 'external'],
  ['pnpm install', 'local-write'],
  ['pnpm add zod', 'local-write'],
  ['pnpm --filter core test', 'local-write'],
  ['pnpm publish -r', 'external'],
  ['pnpm dlx create-vite app', 'unknown'],
  ['yarn', 'local-write'],
  ['yarn add lodash', 'local-write'],
  ['yarn npm publish', 'external'],
  ['bun install', 'local-write'],
  ['npx tsc --noEmit', 'read'],
  ['npx tsc', 'local-write'],
  ['npx prettier --check .', 'read'],
  ['npx prettier --write .', 'local-write'],
  ['npx eslint src', 'read'],
  ['npx eslint --fix src', 'local-write'],
  ['npx vitest run', 'local-write'],
  ['npx vercel deploy --prod', 'external'],
  // docker
  ['docker ps', 'read'],
  ['docker images', 'read'],
  ['docker logs web', 'read'],
  ['docker build -t app .', 'local-write'],
  ['docker run --rm app', 'local-write'],
  ['docker compose up -d', 'local-write'],
  ['docker compose ps', 'read'],
  ['docker push registry.example.com/app:1', 'external'],
  ['docker login', 'external'],
  // gh
  ['gh pr view 12', 'read'],
  ['gh pr list', 'read'],
  ['gh pr status', 'read'],
  ['gh pr checks', 'read'],
  ['gh pr create --fill', 'external'],
  ['gh pr merge 12 --squash', 'external'],
  ['gh pr comment 12 -b hi', 'external'],
  ['gh pr checkout 12', 'local-write'],
  ['gh issue list', 'read'],
  ['gh issue create -t bug', 'external'],
  ['gh release create v1.0.0', 'external'],
  ['gh repo view', 'read'],
  ['gh run list', 'read'],
  ['gh workflow run ci.yml', 'external'],
  ['gh api repos/a/b', 'read'],
  ['gh api -X POST repos/a/b/issues', 'external'],
  ['gh api repos/a/b/issues -f title=x', 'external'],
  ['gh auth status', 'read'],
  // http
  ['curl https://api.example.com/items', 'read'],
  ['curl -s -H "Accept: application/json" https://example.com', 'read'],
  ['curl -X POST https://api.example.com/items', 'external'],
  ['curl -XDELETE https://api.example.com/items/1', 'external'],
  ['curl -d @body.json https://api.example.com', 'external'],
  ['curl --json \'{"a":1}\' https://api.example.com', 'external'],
  ['curl -sSd x=1 https://example.com', 'external'],
  ['curl -o out.zip https://example.com/a.zip', 'local-write'],
  ['wget https://example.com/a.zip', 'local-write'],
  ['wget -qO- https://example.com', 'local-write'],
  ['wget --post-data=a=1 https://example.com', 'external'],
  // infra
  ['kubectl get pods', 'read'],
  ['kubectl -n prod describe deploy web', 'read'],
  ['kubectl logs web-1', 'read'],
  ['kubectl apply -f k8s.yaml', 'external'],
  ['kubectl delete pod web-1', 'external'],
  ['kubectl rollout restart deploy/web', 'external'],
  ['terraform plan', 'read'],
  ['terraform validate', 'read'],
  ['terraform init', 'local-write'],
  ['terraform apply -auto-approve', 'external'],
  ['terraform destroy', 'external'],
  ['helm list', 'read'],
  ['helm upgrade --install web ./chart', 'external'],
  ['aws s3 ls s3://bucket', 'read'],
  ['aws s3 cp build/ s3://bucket/ --recursive', 'external'],
  ['aws s3 cp s3://bucket/a.txt .', 'local-write'],
  ['aws ec2 describe-instances', 'read'],
  ['aws lambda update-function-code --function-name f', 'external'],
  ['gcloud run deploy web', 'external'],
  ['gcloud projects list', 'read'],
  // files
  ['rm -rf dist', 'local-write'],
  ['mv a.txt b.txt', 'local-write'],
  ['cp -r src out', 'local-write'],
  ['mkdir -p build', 'local-write'],
  ['touch .keep', 'local-write'],
  ['chmod +x run.sh', 'local-write'],
  ['ln -s a b', 'local-write'],
  ["sed -i 's/a/b/' file.txt", 'local-write'],
  ["sed 's/a/b/' file.txt", 'read'],
  ['tar -xzf a.tgz', 'local-write'],
  ['tar -tzf a.tgz', 'read'],
  ['unzip a.zip', 'local-write'],
  ['echo hi > out.txt', 'local-write'],
  ['echo hi >> out.txt', 'local-write'],
  ['npm test 2>/dev/null', 'local-write'],
  ['ls > /dev/null', 'read'],
  ['cat a.txt | tee b.txt', 'local-write'],
  // reads and pure
  ['cat package.json', 'read'],
  ['ls -la', 'read'],
  ['grep -rn TODO src', 'read'],
  ['rg "fn main" -t rust', 'read'],
  ['find . -name "*.ts"', 'read'],
  ['head -n 20 README.md', 'read'],
  ['wc -l src/*.ts', 'read'],
  ['jq .version package.json', 'read'],
  ['diff a.txt b.txt', 'read'],
  ['echo hello', 'pure'],
  ['pwd', 'pure'],
  ['cd src', 'pure'],
  ['sleep 2', 'pure'],
  ['true', 'pure'],
  ['env', 'read'],
  // languages
  ['node --version', 'read'],
  ['node scripts/build.mjs', 'unknown'],
  ['node --test test/a.test.mjs', 'local-write'],
  ['node script.mjs --test', 'unknown'],
  ['python3 -m pytest -q', 'local-write'],
  ['python -m pip install requests', 'local-write'],
  ['python -m pip list', 'read'],
  ['python script.py', 'unknown'],
  ['pip install -r requirements.txt', 'local-write'],
  ['pip freeze', 'read'],
  ['cargo build --release', 'local-write'],
  ['cargo check', 'read'],
  ['cargo publish', 'external'],
  ['go test ./...', 'local-write'],
  ['go vet ./...', 'read'],
  ['tsc --noEmit', 'read'],
  ['gem push x.gem', 'external'],
  ['twine upload dist/*', 'external'],
  ['poetry publish', 'external'],
  // remote and misc
  ['ssh deploy@host "systemctl restart app"', 'external'],
  ['scp a.txt host:/tmp', 'external'],
  ['rsync -av dist/ host:/var/www', 'external'],
  ['rsync -av src/ backup/', 'local-write'],
  ['make build', 'unknown'],
  ['ruff format .', 'local-write'],
  ['ruff format --check .', 'read'],
  ['ruff check .', 'read'],
  ['ruff check --fix .', 'local-write'],
  ['mvn -q test', 'local-write'],
  ['./mvnw verify', 'local-write'],
  ['mvn deploy', 'external'],
  ['mvn release:perform', 'external'],
  ['mvn', 'unknown'],
  ['./gradlew test', 'local-write'],
  ['gradle publishToMavenLocal', 'external'],
  ['./gradlew build -x test', 'local-write'],
  ['dotnet test', 'local-write'],
  ['dotnet format', 'local-write'],
  ['dotnet run', 'unknown'],
  ['dotnet nuget push x.nupkg', 'external'],
  ['bundle exec rspec', 'local-write'],
  ['bundle exec ./bin/deploy', 'unknown'],
  ['mypy .', 'read'],
  ['pyright', 'read'],
  ['golangci-lint run --fix', 'local-write'],
  ['git symbolic-ref refs/remotes/origin/HEAD', 'read'],
  ['git symbolic-ref --short refs/remotes/origin/HEAD', 'read'],
  ['git symbolic-ref HEAD refs/heads/main', 'local-write'],
  ['git cherry origin/main feature', 'read'],
  ['./scripts/release.sh', 'unknown'],
  ['bash -c "echo hi"', 'unknown'],
  ['some-unknown-tool --flag', 'unknown'],
  ['netlify deploy --prod', 'external'],
  ['vercel', 'external'],
  ['firebase deploy', 'external'],
  // wrappers and composition
  ['sudo rm -rf /tmp/x', 'unknown'],
  ['env NODE_ENV=production npm run build', 'local-write'],
  ['cross-env CI=1 npm test', 'local-write'],
  ['timeout 30 npm test', 'local-write'],
  ['time git status', 'read'],
  ['nohup npm start', 'local-write'],
  ['xargs rm', 'local-write'],
  ['git status && git push', 'external'],
  ['echo $(git push)', 'external'],
  ['git add -A && git commit -m x', 'local-write'],
  ['(cd web && npm run build)', 'local-write'],
  ['C:/Windows/System32/where.exe node', 'unknown'],
  ['git.exe status', 'read'],
  ['FOO=bar', 'pure'],
  ['rfx save', 'local-write'],
  ['rfx sessions', 'read'],
  ['rfx run release-patch --yes', 'unknown'],
];

describe('effect classification', () => {
  it('covers more than 100 commands', () => {
    expect(TABLE.length).toBeGreaterThan(100);
  });

  it.each(TABLE)('%s -> %s', (cmd, effect) => {
    expect(classifyShell(cmd).effect).toBe(effect);
  });

  it('marks the dangerous ones external, as the plan requires', () => {
    for (const c of ['git push', 'npm publish', 'gh pr create', 'curl -X POST https://x.test']) {
      expect(classifyShell(c).effect).toBe('external');
    }
  });

  it('classifies loops and branches by the commands inside them', () => {
    // Regression (fifth live eval): a read-only `for` loop was `unknown`, so verification
    // replayed it from the recording and could not tell whether the script was right.
    expect(
      classifyShell('ls -la migrations/; for f in migrations/*; do echo "== $f"; cat "$f"; done')
        .effect,
    ).toBe('read');
    expect(classifyShell('for f in *.tmp; do rm "$f"; done').effect).toBe('local-write');
    expect(classifyShell('if git diff --quiet; then echo clean; else git status; fi').effect).toBe(
      'read',
    );
    expect(classifyShell('while true; do git push; done').effect).toBe('external');
    expect(classifyShell('for f in a b; do mystery-tool "$f"; done').effect).toBe('unknown');
  });

  it('treats unparseable commands as unknown', () => {
    expect(classifyShell('echo "oops').effect).toBe('unknown');
    expect(classifyShell('echo "oops').parsed).toBe(false);
  });

  it.each([
    ['find . -name "*.log" -delete', 'local-write'],
    ['find . -type f -exec rm {} \\;', 'local-write'],
    ['find . -maxdepth 1 -exec git push \\;', 'external'],
    ["find . -name '*.ts' -exec grep -l foo {} +", 'read'],
    ['fd -e tmp -x rm', 'local-write'],
    ["awk '{print $1}' data.txt", 'read'],
    ['awk \'$3 > 5 || $1 == 2 {print $1 "->" $2}\' data.txt', 'read'],
    ['awk \'{print > "out.txt"}\' data.txt', 'local-write'],
    ['awk \'BEGIN { system("git push") }\'', 'unknown'],
    ["sed -n '1,5p' a.txt", 'read'],
    ["sed 's/a/b/w out.txt' a.txt", 'local-write'],
    ["sed -Ei 's/a/b/' a.txt", 'local-write'],
    ['sort --output=a.txt a.txt', 'local-write'],
    ['uniq a.txt b.txt', 'local-write'],
    ['yq -i .version=2 a.yml', 'local-write'],
    ['git diff --output=changes.patch', 'local-write'],
    ['git config --unset user.name', 'local-write'],
    ['git reflog expire --all', 'local-write'],
  ])('sees the write or command hidden in a reading tool: %s', (cmd, effect) => {
    expect(classifyShell(cmd).effect).toBe(effect);
  });

  it('explains each command', () => {
    const r = classifyShell('git status && git push');
    expect(r.commands.map((c) => c.effect)).toEqual(['read', 'external']);
    expect(r.commands[1]!.reason).toMatch(/remote/);
  });

  it('orders effects', () => {
    expect(maxEffect('read', 'external')).toBe('external');
    expect(maxEffect('local-write', 'read')).toBe('local-write');
    expect(needsConfirmation('unknown')).toBe(true);
    expect(needsConfirmation('local-write')).toBe(false);
    expect(classifyArgv([])[0]).toBe('pure');
  });
});

describe('code typed into a command', () => {
  const cases: [string, string][] = [
    [`node -e "require('child_process').execSync('git push')"`, 'unknown'],
    [`node -e "fetch('https://x.y')"`, 'unknown'],
    [`node -e "const f=require('fs');f.writeFileSync('a','b')"`, 'local-write'],
    [`node -p "require('./package.json').version"`, 'read'],
    [`node -e "\${CODE}"`, 'unknown'],
    [`node -e "$CODE"`, 'unknown'],
    [
      `for l in en es; do node -e "const p='l/$l.json';require('fs').writeFileSync(p,'x')"; done`,
      'local-write',
    ],
    [
      `for l in *.json; do node -e "const p='$l';require('fs').writeFileSync(p,'x')"; done`,
      'unknown',
    ],
    [`for l in fetch; do node -e "$l('http://x')"; done`, 'unknown'],
    [`node -r ./x.js -e "1"`, 'unknown'],
    [`node -e "[]['constructor']['constructor']('x')()"`, 'unknown'],
    [`node -e "[]['\\x63onstructor']"`, 'unknown'],
    [`node -e "if(x) /'/.test(y); fetch('a')"`, 'unknown'],
    [`python3 -c "import os; os.system('x')"`, 'unknown'],
    [`python3 -c "import os as o; o.system('x')"`, 'unknown'],
    [`python3 -c "from os import system"`, 'unknown'],
    [`python3 -c "import json,os; os.remove('x')"`, 'local-write'],
    [`python3 -c "import glob; glob.os.system('x')"`, 'unknown'],
    [`python3 -c "x=__import__('os')"`, 'unknown'],
    [`python3 -c "import json;print(json.load(open('a.json'))['v'])"`, 'read'],
    [`python3 -c "open('a','w').write('x')"`, 'local-write'],
    [`python3 -c "import urllib.request"`, 'unknown'],
    [`python3 - <<'EOF'\nimport json\nprint(1)\nEOF`, 'read'],
    [`python3 - <<EOF\nprint("$X")\nEOF`, 'unknown'],
    [`python3 -`, 'unknown'],
    [`node`, 'unknown'],
    [`sudo node -e "1"`, 'unknown'],
    [`xargs node -e "$X"`, 'unknown'],
    [`node -e "process.env.X"`, 'unknown'],
    [`node -e "import('http')"`, 'unknown'],
    [`node --input-type=module -e "import fs from 'node:fs'; fs.rmSync('a')"`, 'local-write'],
    [`node --input-type=module -e "import h from 'node:http'"`, 'unknown'],
    [`node -e "const r=require; r('http')"`, 'unknown'],
    [`node -e "const {test}={test:1}"`, 'unknown'],
    [`node x.js --help`, 'unknown'],
    [`python3 -c "f=f'{__import__(1)}'"`, 'unknown'],
    ["node -e 'console.log(`${fetch(1)}`)'", 'unknown'],
    ["node -e 'console.log(`a ${1+1} b`)'", 'read'],
  ];
  it.each(cases)('%s is %s', (command, effect) => {
    expect(classifyShell(command).effect).toBe(effect);
  });
  it('is unknown when PowerShell fills in part of it', () => {
    expect(classifyPowerShell(`node -e "require('fs').rmSync('$f')"`).effect).toBe('unknown');
    expect(classifyPowerShell(`node -e "require('fs').rmSync('a')"`).effect).toBe('local-write');
  });
});

describe('usesNetwork', () => {
  it('flags commands that reach the network', async () => {
    const { usesNetwork } = await import('../src/effects.ts');
    for (const c of [
      'curl https://x.test',
      'git fetch',
      'git push',
      'npm view react',
      'gh pr list',
      'sudo npm install',
      'npx create-app x',
      'echo "unparsed',
    ]) {
      expect(usesNetwork(c), c).toBe(true);
    }
    for (const c of [
      'git status',
      'git commit -m x',
      'npm version patch',
      'npm test',
      'npx tsc --noEmit',
      'ls -la',
      'cat a | grep b',
    ]) {
      expect(usesNetwork(c), c).toBe(false);
    }
  });
});
