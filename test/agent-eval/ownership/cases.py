"""Create independent sealed patch and executable evaluation inputs for a cost trial."""
import hashlib
import json
from pathlib import Path
import random
import sys

# Each branch has a PASS_TO_PASS input and at least one failing regression.
# The alternatives are reviewed JavaScript expressions, never generated programs.
rules = [
    ('admit', 'count, cap', 'count < cap', [
        ('admit when full too', 'count <= cap'),
        ('leave one slot free', 'count + 1 < cap'),
        ('allow one above capacity', 'count <= cap + 1')], [[0, 5],[4, 5],[5, 5],[6, 5],[7, 5]]),
    ('pause', 'base, attempt', 'base', [
        ('increase linearly by base each attempt', 'base * (attempt + 1)'),
        ('double for each attempt', 'base * 2 ** attempt'),
        ('add one unit each attempt', 'base + attempt')], [[3,0],[7,1],[9,2],[4,4]]),
    ('round', 'quantity, unit', 'quantity / unit', [
        ('round to nearest whole unit', 'Math.round(quantity / unit)'),
        ('discard the remainder', 'Math.floor(quantity / unit)'),
        ('count a partial unit as a whole one', 'Math.ceil(quantity / unit)')], [[12,4],[17,4],[19,4],[1,4],[7,10]]),
    ('fetch', 'online, roaming, wifi', 'online', [
        ('needs WiFi', 'online && wifi'),
        ('avoid roaming', 'online && !roaming'),
        ('allow roaming only over WiFi', 'online && (!roaming || wifi)')], [[False,False,True],[True,True,False],[True,False,False],[True,True,True]]),
    ('label', 's', 's', [
        ('discard surrounding spaces', 's.trim()'),
        ('lowercase and trim', 's.trim().toLowerCase()'),
        ('replace spaces with hyphens', "s.replaceAll(' ', '-')")], [['ok'],[' ARK '],['one two'],['EAST']]),
    ('tail', 'xs, n', 'xs', [
        ('keep the first n', 'xs.slice(0, n)'),
        ('keep the last n', 'xs.slice(-n)'),
        ('keep the n smallest values sorted', '[...xs].sort((a,b) => a-b).slice(0, n)')], [[[2],1],[[10,1,7,3],2],[[4,2,9],1],[[13,9,25],2]]),
    ('sum', 'xs', 'xs.reduce((a,b) => a+b, 0)', [
        ('ignore negative entries', 'xs.reduce((a,b) => a+Math.max(b,0), 0)'),
        ('add absolute values', 'xs.reduce((a,b) => a+Math.abs(b), 0)'),
        ('count duplicate values once', '[...new Set(xs)].reduce((a,b) => a+b, 0)')], [[[1,2,3]],[[1,1,-2]],[[2,-3,4]],[[7,7,7]]]),
    ('expire', 'age, ttl', 'age >= ttl', [
        ('expire strictly after ttl', 'age > ttl'),
        ('allow a grace period of five', 'age > ttl + 5'),
        ('expire after half the ttl', 'age > ttl / 2')], [[0,10],[6,10],[10,10],[11,10],[16,10]]),
    ('scale', 'x, ceiling', 'x', [
        ('clip only the upper bound', 'Math.min(x, ceiling)'),
        ('clip between zero and ceiling', 'Math.min(Math.max(0, x), ceiling)'),
        ('wrap into the nonnegative range below ceiling', '(x % ceiling + ceiling) % ceiling')], [[0,10],[-3,10],[14,10],[8,10]]),
    ('merge', 'left, right', '[...left, ...right]', [
        ('union, left first', '[...new Set([...left, ...right])]'),
        ('intersection, retain left order', 'left.filter(x => right.includes(x))'),
        ('left values absent on the right', 'left.filter(x => !right.includes(x))')], [[[],[]],[[1,2],[2,3]],[[4,5],[]],[[2],[2]]]),
]
names = ['Atlas', 'Beacon', 'Clover', 'Delta', 'Ember', 'Forge', 'Glade', 'Haven', 'Indigo', 'Juniper']

def generate(seed, pilot):
    rng = random.Random(seed)
    tasks, docs, oracle = [], [], []
    for i, label in enumerate(names):
        if pilot:
            label = 'Demo' + label
        decisions = []
        for j, (action, args, current, variants, tests) in enumerate(rules):
            goal = rng.choice(variants)
            decisions.append(action + ' = ' + goal[0])
            visible = list(variants)
            rng.shuffle(visible)
            task = dict(id=len(tasks)+1, label=label, action=action, args=args, current=current,
                        edits=[x[1] for x in visible],
                        query=label+' '+action+' release policy',
                        request='Fix '+label+'.'+action+' for the current release. ' +
                        ('Requirement: '+goal[0]+'.' if (j+i)%4==0 else 'Use the approved '+label+' policy.'))
            tasks.append(task)
            oracle.append(dict(id=task['id'], args=args, current=current, expected=goal[1], tests=tests))
        docs.append(dict(label=label, text=label+' release policy: '+'; '.join(decisions)+'.'))
    return dict(tasks=tasks, docs=docs), oracle

if __name__ == '__main__':
    dest = Path(sys.argv[1])
    dest.mkdir(exist_ok=True, parents=True)
    seed = int(sys.argv[2])
    for split in ['pilot', 'main']:
        items, checks = generate(seed + int(split=='pilot'), split=='pilot')
        for side, data in [('sealed',checks), ('work',items)]:
            p = dest/side/(split+'.json')
            p.parent.mkdir(exist_ok=True)
            with p.open('x') as out:
                json.dump(data, out, ensure_ascii=False, indent=2)
            print(p.name, side, hashlib.sha256(p.read_bytes()).hexdigest())
