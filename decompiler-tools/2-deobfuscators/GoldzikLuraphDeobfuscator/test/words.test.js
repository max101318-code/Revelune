'use strict';
// Name parts: what lib/dec/naming/words.js makes of texts, and that no text of a script can stop the naming pass.
const { parse } = require('../lib/lang/parser');
const { renameLocals } = require('../lib/dec/names');
const { camel, glue } = require('../lib/dec/naming/words');
const { Suite } = require('./harness');

const suite = new Suite('words');
const same = (label, got, wanted) => suite.check(label, got === wanted, `expected ${wanted}, got ${got}`);

same('words of a text become a name', camel('Log in'), 'logIn');
same('digits alone are no name', camel('0'), null);
same('shared words appear once', glue('mainFrame', 'FrameLabel'), 'mainFrameLabel');
same('first part without words', glue(null, 'Label'), 'label');
same('second part without words', glue('userCount', null), 'userCount');

// labels often start with a number that the script replaces later
for (const text of ['0', '$5', '10%', '...', '-', '']) {
  suite.test(`a label with the text ${JSON.stringify(text)}`, () => {
    const source = `local v1 = Instance.new("TextLabel")\nv1.Text = ${JSON.stringify(text)}\nv1.Title = ${JSON.stringify(text)}\nv1.Parent = game`;
    renameLocals(parse(source), { target: 'roblox' });
  });
}

suite.finish();
