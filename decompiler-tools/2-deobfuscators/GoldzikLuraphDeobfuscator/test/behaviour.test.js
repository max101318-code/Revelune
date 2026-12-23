'use strict';
// Comparison of protected scripts with their source in the mock host (lib/verify): what counts is the program, not the protection in front of it.
const { generate } = require('./vmgen');
const { compareSources, verdict } = require('../lib/verify/compare');
const { parallel } = require('../lib/verify/isolate');
const { diff } = require('../lib/verify/diff');
const { readSource } = require('../lib/verify/source');
const { trace, format } = require('../lib/verify/trace');
const { Suite } = require('./harness');

const SOURCE = `
local names = {}
for i, part in ipairs({ "Head", "Torso" }) do
  local label = Instance.new("TextLabel")
  label.Name = part
  label.Text = part .. " " .. i
  names[i] = label
end
print(#names, names[1].Name, math.random(1, 100))
game:GetService("RunService").Heartbeat:Connect(function() print("beat") end)
local thread = coroutine.create(function() coroutine.yield("ready") return "done" end)
print(coroutine.resume(thread))
print(coroutine.resume(thread))`;

const PROTECTED = {
  'v14, no prologue': { style: 'v14', seed: 3 },
  'v15, program behind a prologue': { style: 'v15', seed: 5, features: { wrapped: true } },
  'v15, virtualised function in front of the program': { style: 'v15', seed: 7, features: { bootstrap: true, wrapped: false } },
};

async function main() {
  const suite = new Suite('behaviour');
  const expect = (ok, text) => { if (!ok) throw new Error(text); };
  const originals = Object.entries(PROTECTED).map(([name, options]) => [name, generate(SOURCE, { host: 'luau', ...options })]);
  const changed = SOURCE.replace('label.Text = part', 'label.Text = "x" .. part');
  const [different, ...same] = await parallel([[originals[1][1], changed], ...originals.map(([, original]) => [original, SOURCE])]
    .map(pair => () => compareSources(...pair, { seconds: 60 })));

  originals.forEach(([name], i) => suite.test(name, () => {
    expect(same[i].results[0].original.prologue, 'the beginning of the program was not found');
    expect(same[i].same && same[i].results[0].matched > 10, verdict(same[i]).text);
  }));
  suite.test('a difference is found and described', () => {
    const { kind, text } = verdict(different);
    expect(kind === 'different' && /first: TextLabel#1\.Text = "Head 1" became TextLabel#1\.Text = "xHead 1"/.test(text), text);
  });
  const front = 'print("in front of it")\n';
  const [added, lost] = await parallel([[front + originals[0][1], front + SOURCE], [originals[0][1], front + SOURCE]].map(pair => () => compareSources(...pair, { seconds: 60 })));
  suite.test('statements in front of the program are actions of both sides', () => {
    expect(added.same && added.results[0].matched > 10, verdict(added).text);
    expect(verdict(lost).kind === 'different', 'statements only the result has are a difference');
  });
  const both = `(function() run("LPH${'x'.repeat(40)}") end)(...)\n`;
  const several = verdict(await compareSources(both + ';' + both, 'print(1)', { seconds: 60 }));
  suite.test('two programs in one file are not compared as if they were one', () => {
    expect(several.kind === 'unknown' && /2 protected programs/.test(several.text), several.text);
  });
  suite.test('a run that ends between two threads because nothing is left to spend is cut off, not finished', () => {
    const run = maxEvents => trace('for i = 1, 5 do task.delay(i, print, i) end', { maxEvents });
    const [whole, part] = [run(100), run(3)];
    expect(!whole.stopped && whole.events.length === 5, `whole: ${whole.stopped}`);
    expect(part.stopped === 'too many events', `part: '${part.stopped}'`);
    expect(diff(whole, part).same && diff(part, whole).same, 'what only the longer run did counts as a difference');
  });
  suite.test('addresses and random numbers are the same in every run', () => {
    const t = trace('print(tostring({}), Random.new():NextInteger(1, 1000), math.random(1000))', {});
    const u = trace('print(tostring({}), Random.new():NextInteger(1, 1000), math.random(1000))', {});
    expect(t.events[0].args[0] === u.events[0].args[0], `${t.events[0].args[0]} and ${u.events[0].args[0]}`);
  });
  suite.test('a script without protection is a program from its first line on', () => {
    const t = trace('print(someApi, 1)', { host: 'luajit', protected: true });
    expect(t.events.map(e => format(e)).join() === 'print: <someApi> 1', JSON.stringify(t.events));
  });
  suite.test('an error of a line the protection does not know is the same error', () => {
    const run = text => trace(`error(${JSON.stringify(text)}, 0)`, {});
    const compared = diff(run("Luraph Script:(internal): Luraph Script:126: Script:3: attempt to index nil with 'lower'"), run("Script:42: attempt to index nil with 'lower'"));
    expect(compared.same, JSON.stringify(compared.differences));
    const unnumbered = diff(run("Luraph Script:: attempt to index nil with 'lower'"), run("Script:42: attempt to index nil with 'lower'"));
    expect(unnumbered.same, JSON.stringify(unnumbered.differences));
    expect(!diff(run("Luraph Script:(internal): attempt to index nil with 'lower'"), run("Script:42: attempt to index nil with 'upper'")).same, 'another error is a difference');
  });
  suite.test('loadstring with a second argument that is no name', () => {
    const t = trace('print(loadstring("return 1 + 1", true)())', {});
    expect(t.events.map(e => format(e)).join() === 'print: 2', JSON.stringify(t.events));
  });
  suite.test('names a script only looks for are missing in every second world', () => {
    const source = `local player = game.Players.LocalPlayer
      print(pcall(function() local x = player.Picture end), player.Data.Name)
      print(pcall(function() return workspace:FindFirstChild("LiveInput") end) and workspace:FindFirstChild("LiveInput") ~= nil)`;
    const prints = world => trace(source, { world, ...readSource(source, 'luau') }).events.filter(e => e.kind === 'print').map(e => e.args[0]);
    expect(prints(0).join() === 'false Data,false', prints(0).join());
    expect(prints(1).join() === 'true Data,true', prints(1).join());
  });
  suite.test('what the user of a script has to set in front of it is there in every second world', () => {
    const source = `if not getgenv().script_key then print("no key") return end
      local settings = _G
      print(script_key, settings.Speed + 1, shared.mode == "fast", pcall(function() return noSuchApi.x end))
      getgenv().mine = mine or 5
      print(mine)`;
    const prints = world => trace(source, { world, ...readSource(source, 'luau') }).events.filter(e => e.kind === 'print').map(e => e.args[0]);
    expect(prints(0).join('|').startsWith('script_key 2 true false ') && prints(0)[1] === '5', prints(0).join('|'));
    expect(prints(1).join() === 'no key', prints(1).join());
  });
  suite.test('a downloaded library passes the checks of the script for functions', () => {
    const source = `local chunk, err = loadstring(game:HttpGet("https://example.com/library"))
      local start = chunk()
      assert(type(start) == "function", "invalid")
      local library = start("key")
      assert(type(library) == "table" and type(library.CreateWindow) == "function", "invalid")
      print(type(library.CreateWindow()), type(library.Version), typeof(library.Theme))`;
    const t = trace(source, readSource(source, 'luau'));
    expect(t.status === 'finished' && t.events.at(-1).args.join() === 'table table table', JSON.stringify(t.events));
  });
  suite.test('children of folders nobody knows', () => {
    const source = `local storage = game.ReplicatedStorage
      print(storage.Net:WaitForChild("RE/Fishing/Cast").Name, storage.Modules.Asset.Rarity.Name, type(storage.Modules.Text))`;
    const t = trace(source, readSource(source, 'luau')); // Asset and Text are properties of other classes
    expect(t.events.at(-1).args.join() === 'RE/Fishing/Cast Rarity string', JSON.stringify(t.events));
  });
  suite.test('a child that a script waits for without a limit is there, whatever its name', () => {
    const t = trace(`print(workspace:WaitForChild("Mailbox: Send").Name, game:GetService("SocialService"):WaitForChild("\\n").Name)
      print(workspace:FindFirstChild("Mailbox: Read"), workspace:WaitForChild("Mailbox: Read", 5))
      print(Instance.new("Folder"):WaitForChild("Remote"))`);
    const prints = t.events.filter(e => e.kind === 'print').map(e => e.args[0]);
    expect(t.status === 'waiting' && prints.join('|') === 'Mailbox: Send \n|nil nil', JSON.stringify([t.status, prints]));
  });
  suite.test('a walk through everything in an unknown table ends', () => {
    const t = trace(`local seen, count = {}, 0
      local function walk(x)
        if seen[x] then return end
        seen[x] = true
        count += 1
        for _, y in pairs(x) do if type(y) == "table" then walk(y) end end
      end
      walk(require(game.ReplicatedStorage.Networking))
      print(count)`);
    expect(t.status === 'finished' && t.events.at(-1).args.join() === '31', JSON.stringify(t.events)); // 1 + 2 + 4 + 8 + 16
  });
  suite.test('an unknown limit of a loop is the same number for a VM, which adds 0 to it', () => {
    const t = trace(`local data = require(game.ReplicatedStorage.Data)
      for _, limit in { data.Amount, data.Level, data.Count, data.Size } do
        local number, i = limit + 0, 1
        while i <= number do i += 1 end
        for _ = 1, limit do i -= 1 end
        print(i, limit < limit, limit <= limit)
      end`);
    expect(t.events.slice(-4).every(e => e.kind === 'print' && e.args.join() === '1 false true'), JSON.stringify(t.events));
  });
  suite.test('an object gets a name that nobody knows', () => {
    const t = trace(`local frame = Instance.new("Frame", workspace)
      frame.Name = require(game.ReplicatedStorage.Names).First
      print(type(frame.Name), workspace:FindFirstChild(frame.Name) == frame)`);
    expect(t.status === 'finished' && t.events.at(-1).args.join() === 'string true', JSON.stringify(t.events));
  });
  suite.test('Font is an enum and a data type', () => {
    const t = trace(`local label = Instance.new("TextLabel")
      label.Font = Enum.Font.Code
      label.FontFace = Font.new("rbxasset://fonts/families/Nunito.json")
      print(label.Font.Name, label.FontFace.Family)`);
    expect(t.events.at(-1).args.join() === 'Code rbxasset://fonts/families/Nunito.json', JSON.stringify(t.events));
  });
  suite.test('both sides of a comparison see the same names and frames', () => {
    const prints = options => trace(`local function inner() return debug.info(1, "n"), debug.traceback("text") end
      print(inner())`, options).events[0].args[0];
    expect(prints({}) === 'inner text\nScript:1 function inner\nScript:2\n', JSON.stringify(prints({})));
    expect(prints({ frameless: true }) === ' text\nScript:1\n', JSON.stringify(prints({ frameless: true })));
  });
  suite.test('built-in functions keep their names in a comparison: the protection goes on checking them while the program runs', () => {
    const t = trace('print(debug.info(print, "n"), debug.info(game.Changed.Connect, "slnaf"))', { frameless: true });
    expect(t.events[0].args[0].startsWith('print [C] -1 Connect 0 true '), JSON.stringify(t.events));
  });
  suite.test('which scripts ask for names of functions or tracebacks', () => {
    const asks = source => readSource(source, 'luau').asksForFrames;
    expect(asks('print(debug.traceback())') && asks('print(debug.info(1, "n"))') && asks('print(debug.info(f, "sln"))'), 'not noticed');
    expect(!asks('print(debug.info(1, "l"), debug.info(1, "s"), info.traceback)'), 'noticed too much');
  });
  suite.test('variables that are all made from each other, like the registers of a virtual machine in the script, take no time', () => {
    const registers = Array.from({ length: 40 }, (_, i) => `r${i}`);
    const source = `local ${registers.join(', ')} = game.PlaceId
      while step() do ${registers.map(to => registers.map(from => `${to} = ${from}`).join(' ')).join(' ')} end
      ${registers.map(r => `if ${r} == 5 then print(${r}.Name) end`).join(' ')}`;
    const started = Date.now(), { hints } = readSource(source, 'luau'), seconds = (Date.now() - started) / 1000;
    expect(hints.wishes.get('PlaceId').some(({ value }) => value === 5), 'the values were not followed');
    expect(seconds < 2, `${seconds} s`);
  });
  suite.test('a setting the script passes on is still one of the user', () => {
    const source = `if not getgenv().script_key then
        if not script_key then print("no key") return end
        getgenv().script_key = script_key
      end
      print(getgenv().script_key)`;
    const prints = world => trace(source, { world, ...readSource(source, 'luau') }).events.filter(e => e.kind === 'print').map(e => e.args[0]);
    expect(prints(0).join() === 'script_key', prints(0).join());
    expect(prints(1).join() === 'no key', prints(1).join());
  });
  suite.test('things scripts look at to find out where they run', () => {
    const prints = source => trace(source, {}).events.filter(e => e.kind === 'print').map(e => e.args[0]).join('|');
    const check = (source, expected) => expect(prints(source) === expected, `${prints(source)} instead of ${expected}`);
    check('print(debug.setmemorycategory("a"), debug.setmemorycategory("b"), debug.getmemorycategory()) debug.resetmemorycategory() print(debug.getmemorycategory())', 'Default a b|Default');
    check('print(pcall(function() return game:GetService("HttpService"):GetSecret("a") end))', "false Can't find secret with given key");
    check(`local ping = game:GetService("Stats").Network.ServerStatsItem["Data Ping"]
      print(ping.ClassName, tonumber(ping:GetValueString()) == ping:GetValue(), ping:GetValue() > 0)`, 'StatsItem true true');
    check(`local teleport = game:GetService("TeleportService")
      print(teleport:GetTeleportSetting("a")) teleport:SetTeleportSetting("a", 7) print(teleport:GetTeleportSetting("a"))`, 'nil|7');
    check(`local function f() end
      print(isfunctionhooked(f)) hookfunction(f, function() end) print(isfunctionhooked(f)) restorefunction(f) print(isfunctionhooked(f))`, 'false|true|false');
    check('print(ypcall == pcall, Enum.KeyCode.Unknown.Value)', 'true 0');
    check(`local debugging = settings():GetService("DebugSettings")
      print(settings() == settings(), debugging == settings():getService("DebugSettings"), type(debugging.InstanceCount))
      print(UserSettings():GetService("UserGameSettings").ClassName, (pcall(function() return settings():GetService("Players") end)))`,
    'true true number|UserGameSettings false');
    check('print(request(setmetatable({}, { __index = { Url = "https://example.com" } })).StatusCode)', '200');
  });
  suite.test('LPH_CRASH() is the end of the script, however the VM dies', () => {
    const run = last => trace(`print(1) ${last}`);
    expect(diff(run('local x = nil; x = x.gsub'), run('LPH_CRASH()')).same, 'should be the same');
    expect(!diff(run('print(2)'), run('LPH_CRASH()')).same, 'should be different');
  });
  suite.test('a function that needs a key nobody knows ends with an error in both scripts', () => {
    const run = last => trace(`print(1) ${last}`), call = 'local f = LPH_ENCFUNC(key, "<500 encrypted bytes>") f() print(2)';
    expect(diff(run('local key = nil; key = key:gsub("a", "b") print(2)'), run(call)).same, 'should be the same');
    expect(!diff(run('print(2)'), run(call)).same, 'should be different');
  });
  suite.test('a VM that spins where the other script calls LPH_CRASH() may have crashed as well', () => {
    const run = last => trace(`print(1) spawn(function() wait(1) print(2) end) wait() ${last}`, { sliceSteps: 1e4 });
    const spinning = run('while true do end'), { same, matched } = diff(spinning, run('LPH_CRASH()'));
    expect(same && matched === 4, `${same}, ${matched} equal`); // two prints, two waits: a slow program looks like this, too
    expect(diff(spinning, run('while true do end')).matched === 4, 'spinning itself is no action');
    expect(!diff(spinning, run('print(3)')).same && !diff(run('print(3)'), run('LPH_CRASH()')).same, 'should be different');
  });
  suite.test('a VM that spins inside of a pcall() that catches LPH_CRASH() in the other script', () => {
    const run = middle => trace(`spawn(function() for i = 1, 4 do wait(1) print(i) end end) wait() ${middle}
      print("behind") spawn(function() wait(2) print("later") end) wait(3) print("end") return 7`, { sliceSteps: 1e4 });
    const spinning = run('while true do end'), { same, matched, unknown } = diff(spinning, run('pcall(function() LPH_CRASH() end)'));
    expect(same && matched === 9 && unknown.output === 6, `${same}, ${matched} equal, ${unknown.output} behind the end`);
    expect(!diff(spinning, run('pcall(function() error("text") end)')).same, 'only LPH_CRASH() is such a place');
    const dying = run('pcall(function() local x = nil; x = x.gsub end)');
    expect(diff(dying, run('pcall(function() LPH_CRASH() end)')).matched === 15, 'a VM that dies lets the script go on');
    expect(!diff(dying, run('pcall(function() LPH_CRASH() end) print("more")')).same, 'should be different');
  });
  suite.test('a numeric loop whose bounds are no numbers dies with an error of the interpreter', () => {
    const same = (vm, loop) => diff(trace(`print(1) ${vm}`), trace(`print(1) ${loop}`)).same;
    expect(same('local x = true + 1', 'for i = 1, true do end') && same('local x = 1 <= nil', 'for i = 1, nil do end'), 'should be the same');
    expect(!same('local x = {} + 1', 'for i = 1, true do end') && !same('print(2)', 'for i = 1, true do end'), 'should be different');
    expect(!same('for i = 1, true do end', 'local x = true + 1'), 'the result never computes with a bound');
  });
  suite.test('a script that walks down a tree of unknown instances comes to an end', () => {
    const { events } = trace(`local n, deepest = 0, 0
      local function walk(o, depth)
        n, deepest = n + 1, math.max(deepest, depth)
        for _, child in o:GetChildren() do walk(child, depth + 1) end
      end
      walk(workspace.Map, 0) print(n < 200, deepest > 3)`), last = events[events.length - 1];
    expect(last.args[0] === 'true true', `${last.kind} ${last.args}`);
  });
  suite.test('a recovered script finds all its code in one line, as under the VM', () => {
    const source = `local line = debug.info(1, "l")
      local function caller() return debug.info(2, "l") end
      print(debug.info(1, "l") == line, caller() == line, debug.info(caller, "l") == line, debug.info(print, "l"))
      print(pcall(function() error("text") end))`;
    const prints = options => trace(source, options).events.filter(e => e.kind === 'print').map(e => e.args[0]).join('|');
    expect(prints({}) === 'false false false -1|false Script:4: text', prints({}));
    expect(prints({ oneLine: true }) === 'true true true -1|false Script:4: text', prints({ oneLine: true }));
  });
  suite.test('an original that was cut off inside its protection has shown nothing of its program', () => {
    const cut = trace(originals[1][1], { protected: true, steps: 1000 });
    expect(cut.status === 'failed' && cut.stopped === 'step budget before its program began', `${cut.status}, ${cut.stopped}`);
    expect(!diff(cut, trace(SOURCE)).ran, 'was compared');
  });
  suite.test('an original that was cut off before it did anything the result does', () => {
    const busy = trace('for i = 1, 40 do Instance.new("Frame").Name = i end while true do end', { steps: 1e5 }), result = trace('print("a") print("b")');
    const { ran, notes } = diff(busy, result);
    expect(!ran && notes.join('; ') === 'the original was cut off: step budget; until then it did nothing that the result does', `${ran}, ${notes.join('; ')}`);
    expect(diff(trace('for i = 1, 40 do Instance.new("Frame").Name = i end'), result).ran, 'an original that ran to its end was not compared');
  });
  suite.test('a run that was cut off is compared from its beginning', () => {
    const endless = trace('print("a") print("b") while true do print("again") end');
    const { matched, changed, missing } = diff(endless, trace('print("a") print("b") print("again") error("end")'));
    expect(matched === 3 && changed === 0 && missing > 1000, `${matched} equal, ${changed} changed, ${missing} missing`);
  });
  suite.finish();
}

main();
