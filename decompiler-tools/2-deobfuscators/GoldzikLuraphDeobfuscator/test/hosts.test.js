'use strict';
// The host of a program that more than one host can start is found from the names it reads.
const { hostOf, namesOfProgram, namesOfSource } = require('../lib/vm/hosts');
const { parse } = require('../lib/lang/parser');
const { compile } = require('./minicompiler');
const { Suite } = require('./harness');

const suite = new Suite('hosts');

function check(label, source, loaded, expected) {
  suite.test(label, () => {
    const names = { source: namesOfSource(parse(source)), program: namesOfProgram(compile(source)) };
    for (const [form, set] of Object.entries(names)) {
      const got = hostOf(set, loaded);
      if (got !== expected) throw new Error(`${form}: ${got} instead of ${expected} (${[...set].join(' ')})`);
    }
  });
}

check('Counter-Strike', 'client.set_event_callback("paint", function() ui.set(ui.reference("AA", "Other", "x"), entity.get_local_player()) end)', 'roblox', 'luajit');
check('FiveM', 'RegisterNetEvent("a") AddEventHandler("a", function() TriggerClientEvent("b", source) end)', 'luajit', 'fivem');
check('Roblox with variables that are called like libraries of other hosts', 'ui = {} client = game.Players.LocalPlayer print(ui, client, entity)', 'roblox', 'roblox');
check('names the program assigns itself say nothing', 'ui = {} client = {} entity = {} print(ui.x, client.x, entity.x)', 'roblox', 'roblox');
check('one name is not enough', 'print(events)', 'roblox', 'roblox');
check('nothing special', 'print("hello")', 'luajit', 'luajit');
check('a library function that the host does not have', 'local f = debug.getinfo print(f(print).what)', 'roblox', 'luajit');
check('a script for several hosts', 'print(bit32 and bit32.bxor or bit.bxor)', 'roblox', 'roblox');
check('a library function that no host has', 'print(debug.nothing, string.nothing)', 'roblox', 'roblox');
check('the program changes a library', 'debug = { getinfo = print } print(debug.getinfo)', 'roblox', 'roblox');

suite.finish();
