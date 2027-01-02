"""Parse a bounded expression language. Never splice the original response into code."""
import re


def expression(raw, names):
    if not isinstance(raw,str) or len(raw)>256:
        raise ValueError('expression length')
    tokens=re.findall(r'&&|\|\||[()!]|[A-Za-z]+',raw)
    if not tokens or len(tokens)>50 or ''.join(tokens)!=re.sub(r'[ \t]','',raw):
        raise ValueError('unrecognized characters')
    pos=0

    def take(value):
        nonlocal pos
        if pos<len(tokens) and tokens[pos]==value:
            pos+=1
            return True
        return False

    def atom():
        if take('!'):
            return '!'+atom()
        if take('('):
            result=disjunction()
            if not take(')'):
                raise ValueError('unbalanced parentheses')
            return result
        for name in names:
            if take(name):
                return name
        raise ValueError('unknown identifier')

    def conjunction():
        result=atom()
        while take('&&'):
            result='('+result+' && '+atom()+')'
        return result

    def disjunction():
        result=conjunction()
        while take('||'):
            result='('+result+' || '+conjunction()+')'
        return result

    result=disjunction()
    if pos!=len(tokens):
        raise ValueError('unexpected suffix')
    return result


def parse(answer,case):
    try:
        match=re.fullmatch(r'GUARD:[ \t]*([^\n;]+);?[ \t]*\r?\nSTATE:[ \t]*([^\n;]+);?',answer.strip())
        if not match:
            return None
        return dict(guard=expression(match[1],case['inputs']),state=expression(match[2],case['events']))
    except ValueError:
        return None


def selftest():
    fields=['a','b','c']
    assert expression('a && (!b || c)',fields)=='(a && (!b || c))'
    assert expression('!a && b || c',fields)=='((!a && b) || c)'
    for bad in ['a); run()', 'false', 'a;b', 'a && unknown', 'a b', 'a&&', 'b || call()', 'a/*x*/', 'a.foo', 'a\n']:
        try:
            expression(bad,fields)
        except ValueError:
            continue
        raise AssertionError('unsafe expression accepted')


if __name__=='__main__':
    selftest()
