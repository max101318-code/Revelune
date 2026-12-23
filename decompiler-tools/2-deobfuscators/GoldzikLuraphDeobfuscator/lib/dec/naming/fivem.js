'use strict';
// FiveM / CfxLua: natives, framework functions (ESX, QBCore, vRP, ox_lib, MySQL) and events, as far as they help to name variables.
const { ACTION, camel, cap, glue, splitVerb, singular } = require('./words');
const SQL = require('./sql');

const str = e => (e && e.t === 'str' ? e.v : null);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const RGB = ['r', 'g', 'b'];

const RESULTS = {
  PlayerPedId: 'ped', GetPlayerPed: 'ped', PlayerId: 'playerId', GetPlayerServerId: 'serverId', GetPlayerFromServerId: 'player',
  GetPlayerIndex: 'playerId', GetEntityCoords: 'coords', GetFinalRenderedCamCoord: 'camCoords', GetEntityHeading: 'heading',
  GetEntityModel: 'model', GetEntityHealth: 'health', GetEntityMaxHealth: 'maxHealth', GetPedArmour: 'armour', GetEntitySpeed: 'speed',
  GetEntityRotation: 'rotation', GetEntityForwardVector: 'forward', GetEntityVelocity: 'velocity', GetEntityMatrix: ['forward', 'right', 'up', 'position'],
  GetVehiclePedIsIn: 'vehicle', GetVehiclePedIsUsing: 'vehicle', GetVehiclePedIsTryingToEnter: 'vehicle', GetVehiclePedIsEntering: 'vehicle',
  GetClosestVehicle: 'vehicle', GetLastDrivenVehicle: 'vehicle', GetPlayersLastVehicle: 'vehicle', GetVehicleNumberPlateText: 'plate',
  GetDisplayNameFromVehicleModel: 'displayName', GetLabelText: 'label', GetGameTimer: 'now', GetHashKey: 'hash', joaat: 'hash',
  GetCurrentResourceName: 'resourceName', GetInvokingResource: 'invokingResource', GetResourceState: 'resourceState',
  GetResourceMetadata: 'metadata', GetPlayerName: 'playerName', GetPlayerIdentifiers: 'identifiers', GetPlayerIdentifierByType: 'identifier',
  GetPlayerIdentifier: 'identifier', GetNumPlayerIdentifiers: 'identifierCount', GetPlayerEndpoint: 'endpoint', GetPlayerEP: 'endpoint',
  GetPlayerPing: 'ping', GetPlayers: 'players', GetActivePlayers: 'players', GetNumPlayerIndices: 'playerCount',
  GetGamePool: args => ({ CVehicle: 'vehicles', CPed: 'peds', CObject: 'objects', CPickup: 'pickups', CNetObj: 'entities' })[args[0]] || 'entities',
  GetAllVehicles: 'vehicles', GetAllPeds: 'peds', GetAllObjects: 'objects', CreateVehicle: 'vehicle', CreateVehicleServerSetter: 'vehicle',
  CreatePed: 'ped', CreatePedInsideVehicle: 'ped', ClonePed: 'clonedPed', CreateObject: 'object', CreateObjectNoOffset: 'object', CreateCam: 'cam',
  CreateCamWithParams: 'cam', CreateCameraWithParams: 'cam', AddBlipForCoord: 'blip', AddBlipForEntity: 'blip', AddBlipForRadius: 'blip',
  AddBlipForArea: 'blip', GetFirstBlipInfoId: 'blip', GetBlipInfoIdCoord: 'blipCoords', NetworkGetNetworkIdFromEntity: 'netId', VehToNet: 'netId',
  ObjToNet: 'netId', PedToNet: 'netId', NetworkGetEntityFromNetworkId: 'entity', NetToVeh: 'vehicle', NetToPed: 'ped', NetToObj: 'object',
  NetToEnt: 'entity', NetworkGetEntityOwner: 'owner', DoesEntityExist: 'exists', IsPedInAnyVehicle: 'inVehicle', IsPedInVehicle: 'inVehicle',
  IsEntityDead: 'isDead', IsPedDeadOrDying: 'isDead', IsPedFatallyInjured: 'isDead', IsPedArmed: 'isArmed', IsPedAPlayer: 'isPlayer',
  HasModelLoaded: 'hasLoaded', GetSelectedPedWeapon: 'weapon', GetCurrentPedWeapon: ['hasWeapon', 'weapon'], GetAmmoInPedWeapon: 'ammo',
  GetOffsetFromEntityInWorldCoords: 'offsetCoords', GetGroundZFor_3dCoord: ['foundGround', 'groundZ'],
  GetStreetNameAtCoord: ['streetHash', 'crossingHash'], GetStreetNameFromHashKey: 'streetName', GetNameOfZone: 'zone',
  World3dToScreen2d: ['onScreen', 'screenX', 'screenY'], GetScreenCoordFromWorldCoord: ['onScreen', 'screenX', 'screenY'],
  GetGameplayCamCoord: 'camCoords', GetGameplayCamCoords: 'camCoords', GetGameplayCamRot: 'camRotation', GetGameplayCamFov: 'fov',
  GetActiveScreenResolution: ['screenWidth', 'screenHeight'], GetScreenActiveResolution: ['screenWidth', 'screenHeight'],
  StartShapeTestRay: 'rayHandle', StartExpensiveSynchronousShapeTestLosProbe: 'rayHandle', StartShapeTestCapsule: 'rayHandle', CastRayPointToPoint: 'rayHandle',
  StartShapeTestLosProbe: 'rayHandle', GetShapeTestResult: ['rayStatus', 'hit', 'endCoords', 'surfaceNormal', 'entityHit'],
  GetVehicleClass: 'vehicleClass', GetVehicleEngineHealth: 'engineHealth', GetVehicleBodyHealth: 'bodyHealth', GetVehicleFuelLevel: 'fuelLevel',
  GetPedInVehicleSeat: 'occupant', GetVehicleMaxNumberOfPassengers: 'maxPassengers', GetIsVehicleEngineRunning: 'isEngineRunning',
  GetVehicleDoorLockStatus: 'lockStatus', GetVehicleColours: ['primaryColor', 'secondaryColor'], GetVehicleExtraColours: ['pearlescentColor', 'wheelColor'],
  GetNumVehicleMods: 'modCount', GetVehicleMod: 'mod', GetDistanceBetweenCoords: 'distance', Vdist: 'distance', Vdist2: 'distance',
  GetClockHours: 'hours', GetClockMinutes: 'minutes', GetPedBoneCoords: 'boneCoords', GetPedBoneIndex: 'boneIndex', GetFrameTime: 'frameTime',
  GetEntityBoneIndexByName: 'boneIndex', GetWorldPositionOfEntityBone: 'boneCoords', GetSoundId: 'soundId', RequestScaleformMovie: 'scaleform',
  GetOnscreenKeyboardResult: 'inputText', UpdateOnscreenKeyboard: 'keyboardStatus', GetConvar: '$1', GetConvarInt: '$1', GetPedDrawableVariation: 'drawable',
  GetPedTextureVariation: 'texture', GetPlayerRoutingBucket: 'bucket', GetEntityRoutingBucket: 'bucket', LoadResourceFile: 'contents',
  GetPlayerGroup: 'group', GetInteriorFromEntity: 'interior', GetInteriorAtCoords: 'interior', GetPedCauseOfDeath: 'deathCause', GetPedSourceOfDeath: 'killer',
  GetPlayerTargetEntity: ['hasTarget', 'targetEntity'], GetEntityPlayerIsFreeAimingAt: ['isAiming', 'targetEntity'], GetClosestObjectOfType: 'object',
  GetControlInstructionalButton: 'button', CreateRuntimeTxd: 'txd', CreateDui: 'dui', GetDuiHandle: 'duiHandle', GetPlayerToken: 'token',
  'json.decode': 'data', 'json.encode': 'json', 'promise.new': 'promise', 'Citizen.Await': 'result', 'msgpack.unpack': 'data', 'msgpack.pack': 'packed',
  'MySQL.Sync.fetchAll': 'rows', 'MySQL.query.await': 'rows', 'MySQL.Sync.fetchScalar': 'value', 'MySQL.scalar.await': 'value',
  'MySQL.single.await': 'row', 'MySQL.Sync.insert': 'insertId', 'MySQL.insert.await': 'insertId', 'MySQL.Sync.execute': 'affectedRows',
  'MySQL.update.await': 'affectedRows', 'MySQL.rawExecute.await': 'rows', 'lib.callback.await': 'result', 'lib.points.new': 'point',
  GetGroundZAndNormalFor_3dCoord: ['foundGround', 'groundZ', 'normal'], NetworkRequestControlOfEntity: 'hasControl', NetworkHasControlOfEntity: 'hasControl',
  NetworkDoesNetworkIdExist: 'exists', NetworkGetEntityIsNetworked: 'isNetworked', IsVehicleDoorDamaged: 'isDamaged', IsVehicleWindowIntact: 'isIntact', IsVehicleTyreBurst: 'isBurst',
  IsPositionOccupied: 'isOccupied', GetEntityType: 'entityType', GetVehicleCurrentRpm: 'rpm', GetVehicleCurrentGear: 'gear', GetVehicleDirtLevel: 'dirtLevel', GetVehicleOilLevel: 'oilLevel',
  GetVehicleClassFromName: 'vehicleClass', GetVehicleModelNumberOfSeats: 'seatCount', GetPlayerStamina: 'stamina', GetPlayerWantedLevel: 'wantedLevel', GetWeapontypeGroup: 'weaponGroup',
  GetMaxAmmoInClip: 'maxAmmo', GetAmmoInClip: ['hasAmmo', 'clipAmmo'], GetRandomIntInRange: 'randomNumber', GetClosestVehicleNodeWithHeading: ['foundNode', 'nodeCoords', 'nodeHeading'],
  GetClosestVehicleNode: ['foundNode', 'nodeCoords'], GetSafeCoordForPed: ['foundCoords', 'safeCoords'], GetModelDimensions: ['minDimensions', 'maxDimensions'],
  GetGameplayCamRelativeHeading: 'camHeading', GetScreenAspectRatio: 'aspectRatio', GetTextScaleHeight: 'textHeight', GetCurrentServerEndpoint: 'serverEndpoint', IsEntityPlayingAnim: 'isPlaying',
  IsPedOnFoot: 'isOnFoot', IsPedSwimming: 'isSwimming', IsPauseMenuActive: 'isPaused', IsControlPressed: 'isPressed', IsControlJustPressed: 'isPressed', IsDisabledControlPressed: 'isPressed',
  IsNuiFocused: 'isFocused', IsPlayerAceAllowed: 'isAllowed', IsDuplicityVersion: 'isServer', GetVehicleLivery: 'livery', GetVehicleWindowTint: 'windowTint', GetVehicleWheelType: 'wheelType',
  GetVehicleXenonLightsColour: 'xenonColor', GetVehicleNeonLightsColour: RGB, GetVehicleCustomPrimaryColour: RGB, GetVehicleCustomSecondaryColour: RGB, GetVehicleTyreSmokeColor: RGB,
  GetVehicleNumberPlateTextIndex: 'plateIndex', GetVehicleTopSpeedModifier: 'speedModifier', GetVehicleEstimatedMaxSpeed: 'maxSpeed', IsPedShooting: 'isShooting',
  'lib.getClosestPlayer': ['closestPlayer', 'closestPed', 'closestCoords'], 'lib.inputDialog': 'input', 'lib.alertDialog': 'answer', 'lib.progressBar': 'completed',
};

// Methods and fields called on ESX, QBCore, xPlayer, ... : matched by the last name only.
const LAST = {
  getSharedObject: 'ESX', GetCoreObject: 'QBCore', GetPlayerFromId: 'xPlayer', GetPlayerFromIdentifier: 'xPlayer', GetExtendedPlayers: 'xPlayers',
  GetPlayerData: 'playerData', getInventoryItem: 'item', getMoney: 'money', getAccount: 'account', getAccounts: 'accounts', getIdentifier: 'identifier',
  getJob: 'job', getGroup: 'group', getName: 'name', getInventory: 'inventory', getLoadout: 'loadout', getCoords: 'coords', getWeight: 'weight',
  GetItemByName: 'item', GetItemsByName: 'items', GetItem: 'item', GetIdentifier: 'identifier', GetPlate: 'plate', GetVehicleProperties: 'vehicleProps',
  GetClosestPlayer: ['closestPlayer', 'closestDistance'], GetClosestPed: ['closestPed', 'closestDistance'], GetClosestObject: ['closestObject', 'closestDistance'],
  GetVehicleInDirection: 'vehicle', GetVehiclesInArea: 'vehicles', GetPlayersInArea: 'nearbyPlayers', GetPlayerByCitizenId: 'Player',
  GetPlayerByPhone: 'Player', GetQBPlayers: 'players', GetWeaponLabel: 'weaponLabel', GetPermission: 'permission', AllocateVehicle: 'vehicle',
};
// 'GetClosestVehicle' of a framework returns the distance too; QBCore.Functions.GetPlayer returns the Player object.
// vRP keeps user ids and player sources apart; everybody writes user_id.
const VRP = {
  getUserId: 'user_id', getUserSource: 'player', getUserIdentity: 'identity', getUserDataTable: 'data', getUserTmpTable: 'tmpData', getUsersByPermission: 'users', getUsers: 'users',
  getUserByRegistration: 'owner_id', getUserByPhone: 'owner_id', getInventory: 'inventory', getInventoryItemAmount: 'amount', getInventoryWeight: 'weight', getInventoryMaxWeight: 'maxWeight',
  computeInvWeight: 'weight', getItemWeight: 'itemWeight', itemNameList: 'itemName', itemIndexList: 'itemIndex', getBankMoney: 'bank', getNearestPlayer: 'nearestPlayer',
  getNearestPlayers: 'nearestPlayers', getNearestVehicle: 'vehicle', getPosition: ['x', 'y', 'z'], getWeapons: 'weapons', getHealth: 'health', prompt: 'input', request: 'accepted', query: 'rows',
  getSData: 'data', getUData: 'data', getUserGroupByType: 'group', tryGetInventoryItem: 'taken', tryPayment: 'paid', tryFullPayment: 'paid', Passport: 'Passport', Identity: 'Identity',
};
const FRAMEWORK = { 'ESX.Game.GetClosestVehicle': ['vehicle', 'distance'], 'QBCore.Functions.GetPlayer': 'Player', 'QBCore.Functions.GetPlayers': 'players',
  'ESX.GetPlayers': 'players' };

// First argument of natives by the noun in their name: SetVehicleDoorsLocked(vehicle, ...), SetBlipSprite(blip, ...).
const NOUN_ARG = /^(?:Set|Get|Is|Does|Has|Delete|Freeze|Clear|Task|Remove|Play|Stop|Attach|Detach|Apply|Give|Reset|Toggle|Roll|Smash|Fix|Explode|Drop|Can|Begin|Start|Knock|Resurrect|Update|Hide|Show|Make|Add|Release|Modify|Decor|Network)(?:Is|Has|Set|Get)?(Entity|Ped|Vehicle|Player|Blip|Object|Cam|Model|Weapon|Interior|Pickup|Scaleform)/;
const ARGS = {
  GetVehiclePedIsIn: ['ped', 'isLastVehicle'], GetVehiclePedIsUsing: ['ped'], GetVehiclePedIsTryingToEnter: ['ped'], GetVehiclePedIsEntering: ['ped'], GetPedInVehicleSeat: ['vehicle', 'seat'],
  GetPlayerFromServerId: ['serverId'], GetVehicleClassFromName: ['model'], GetVehicleModelNumberOfSeats: ['model'], SetPedCoordsKeepVehicle: ['ped', 'x', 'y', 'z'],
  SetDrawOrigin: ['x', 'y', 'z'], World3dToScreen2d: ['x', 'y', 'z'], GetScreenCoordFromWorldCoord: ['x', 'y', 'z'], GetGroundZFor_3dCoord: ['x', 'y', 'z'], DrawText: ['x', 'y'],
  EndTextCommandDisplayText: ['x', 'y'], DrawRect: ['x', 'y', 'width', 'height', 'r', 'g', 'b', 'a'], SetTextColour: ['r', 'g', 'b', 'a'], SetTextScale: ['', 'scale'], SetTextFont: ['font'],
  DrawLine: ['x1', 'y1', 'z1', 'x2', 'y2', 'z2', 'r', 'g', 'b', 'a'], SetEntityAsMissionEntity: ['entity'], FreezeEntityPosition: ['entity', 'isFrozen'], SetEntityVisible: ['entity', 'isVisible'],
  SetEntityInvincible: ['entity', 'isInvincible'], NetworkDoesNetworkIdExist: ['netId'], NetToEnt: ['netId'], SetVehicleEngineHealth: ['vehicle', 'engineHealth'], SetVehicleBodyHealth: ['vehicle', 'bodyHealth'],
  SetVehicleFuelLevel: ['vehicle', 'fuelLevel'], SetVehicleDoorsLocked: ['vehicle', 'lockStatus'], GetDistanceBetweenCoords: ['x1', 'y1', 'z1', 'x2', 'y2', 'z2'], IsEntityAVehicle: ['entity'],
  Wait: ['ms'], 'Citizen.Wait': ['ms'], SetTimeout: ['ms', 'callback'], 'Citizen.SetTimeout': ['ms', 'callback'], CreateThread: ['callback'],
  'Citizen.CreateThread': ['callback'], TriggerServerEvent: ['eventName'], TriggerClientEvent: ['eventName', 'target'], TriggerEvent: ['eventName'],
  TriggerLatentClientEvent: ['eventName', 'target'], RegisterNetEvent: ['eventName', 'callback'], RegisterServerEvent: ['eventName'],
  AddEventHandler: ['eventName', 'callback'], RegisterCommand: ['commandName', 'callback', 'restricted'], RegisterNUICallback: ['callbackName', 'callback'],
  SendNUIMessage: ['message'], SetNuiFocus: ['hasFocus', 'hasCursor'], RequestModel: ['model'], HasModelLoaded: ['model'], IsModelValid: ['model'],
  IsModelInCdimage: ['model'], IsModelAVehicle: ['model'], SetModelAsNoLongerNeeded: ['model'], RequestAnimDict: ['animDict'], HasAnimDictLoaded: ['animDict'],
  RemoveAnimDict: ['animDict'], TaskPlayAnim: ['ped', 'animDict', 'animName'], RequestNamedPtfxAsset: ['assetName'], CreateVehicle: ['model', 'x', 'y', 'z', 'heading'],
  CreatePed: ['pedType', 'model', 'x', 'y', 'z', 'heading'], CreateObject: ['model', 'x', 'y', 'z'], AddBlipForCoord: ['x', 'y', 'z'],
  DeleteEntity: ['entity'], DeleteVehicle: ['vehicle'], DeletePed: ['ped'], DeleteObject: ['object'], DoesEntityExist: ['entity'], GetHashKey: ['modelName'],
  GetPlayerName: ['player'], GetPlayerIdentifiers: ['player'], GetPlayerPed: ['player'], DropPlayer: ['player', 'reason'], GetPlayerPing: ['player'],
  SetEntityCoords: ['entity', 'x', 'y', 'z'], SetEntityCoordsNoOffset: ['entity', 'x', 'y', 'z'], SetEntityHeading: ['entity', 'heading'],
  SetEntityHealth: ['entity', 'health'], SetPedArmour: ['ped', 'armour'], SetPedIntoVehicle: ['ped', 'vehicle', 'seat'],
  TaskWarpPedIntoVehicle: ['ped', 'vehicle', 'seat'], GiveWeaponToPed: ['ped', 'weapon', 'ammo'], RemoveWeaponFromPed: ['ped', 'weapon'],
  SetVehicleNumberPlateText: ['vehicle', 'plate'], SetBlipSprite: ['blip', 'sprite'], SetBlipColour: ['blip', 'color'], SetBlipScale: ['blip', 'scale'],
  SetBlipRoute: ['blip', 'isEnabled'], IsControlJustReleased: ['padIndex', 'control'], IsControlJustPressed: ['padIndex', 'control'],
  IsControlPressed: ['padIndex', 'control'], DisableControlAction: ['padIndex', 'control', 'disabled'], AddTextComponentString: ['text'],
  AddTextComponentSubstringPlayerName: ['text'], NetworkGetEntityFromNetworkId: ['netId'], NetToVeh: ['netId'], NetToPed: ['netId'], NetToObj: ['netId'],
  NetworkGetNetworkIdFromEntity: ['entity'], SetNetworkIdCanMigrate: ['netId', 'canMigrate'], PerformHttpRequest: ['url', 'callback', 'method', 'body', 'headers'],
  LoadResourceFile: ['resourceName', 'fileName'], SaveResourceFile: ['resourceName', 'fileName', 'contents'], GetConvar: ['convarName', 'default'],
  RegisterKeyMapping: ['commandName', 'description', 'inputDevice', 'defaultKey'], 'json.encode': ['data'], 'json.decode': ['json'],
  SetWaypointOff: [], SetNewWaypoint: ['x', 'y'], 'Citizen.Await': ['promise'], SetPlayerRoutingBucket: ['player', 'bucket'], GetConvarInt: ['convarName', 'default'],
  DrawMarker: ['markerType', 'x', 'y', 'z'], SetPlayerModel: ['player', 'model'], SetPedComponentVariation: ['ped', 'component', 'drawable', 'texture', 'palette'],
  GetClosestObjectOfType: ['x', 'y', 'z', 'radius', 'model'], IsPlayerAceAllowed: ['player', 'permission'],
};

// Arguments of framework functions, by the last name only: xPlayer.addMoney(amount), QBCore.Functions.GetPlayer(src), vRP.getUserIdentity(user_id)
const LAST_ARGS = {
  GetPlayerFromId: ['playerId'], GetPlayerFromIdentifier: ['identifier'], GetPlayer: ['playerId'], GetPlayerByCitizenId: ['citizenid'], ShowNotification: ['message'], showNotification: ['message'],
  Notify: ['message', 'notifyType', 'duration'], ShowHelpNotification: ['message'], addMoney: ['amount'], removeMoney: ['amount'], setMoney: ['amount'], getAccount: ['accountName'],
  addAccountMoney: ['accountName', 'amount'], removeAccountMoney: ['accountName', 'amount'], addInventoryItem: ['itemName', 'count'], removeInventoryItem: ['itemName', 'count'], getInventoryItem: ['itemName'],
  setJob: ['job', 'grade'], SetJob: ['job', 'grade'], AddMoney: ['moneyType', 'amount', 'reason'], RemoveMoney: ['moneyType', 'amount', 'reason'], SetMoney: ['moneyType', 'amount'], GetMoney: ['moneyType'],
  AddItem: ['itemName', 'amount', 'slot', 'info'], RemoveItem: ['itemName', 'amount', 'slot'], GetItemByName: ['itemName'], GetItemBySlot: ['slot'], SetMetaData: ['key', 'value'], GetPlate: ['vehicle'],
  SetVehicleProperties: ['vehicle', 'vehicleProps'], GetVehicleProperties: ['vehicle'], SpawnVehicle: ['model', 'coords', 'heading'], TriggerServerCallback: ['callbackName'], TriggerCallback: ['callbackName'],
  openMenu: ['menu'], registerContext: ['context'], showContext: ['contextId'], SetFuel: ['vehicle', 'fuelLevel'], GetFuel: ['vehicle'], GroupDigits: ['amount'], getInterface: ['interfaceName'],
};
// vRP: the user id comes first, the player's source for functions of the client
const USER_FIRST = /^(?:get(?:User(?:Source|Identity|DataTable|TmpTable|GroupByType|Groups)|Inventory\w*|Money|BankMoney|UData)|has(?:Permission|Group)|(?:add|remove)UserGroup|give(?:InventoryItem|Money|BankMoney)|tryGetInventoryItem|try(?:Full)?Payment|set(?:Money|BankMoney|UData)|computeInvWeight|Identity|Source|HasGroup|HasPermission|TakeItem|GiveItem|GenerateItem|ItemAmount)$/;
const USER_REST = { giveInventoryItem: ['itemName', 'amount'], tryGetInventoryItem: ['itemName', 'amount'], getInventoryItemAmount: ['itemName'], hasPermission: ['permission'], hasGroup: ['group'],
  addUserGroup: ['group'], removeUserGroup: ['group'], giveMoney: ['amount'], giveBankMoney: ['amount'], tryPayment: ['amount'], tryFullPayment: ['amount'], setMoney: ['amount'], setBankMoney: ['amount'] };

// Parameters of event handlers by event name, and of callbacks by the function that takes them (after the name argument).
const EVENTS = {
  playerConnecting: ['playerName', 'setKickReason', 'deferrals'], playerJoining: ['oldId'], playerDropped: ['reason'], onResourceStart: ['resourceName'],
  onResourceStop: ['resourceName'], onClientResourceStart: ['resourceName'], onClientResourceStop: ['resourceName'], onServerResourceStart: ['resourceName'],
  onServerResourceStop: ['resourceName'], onResourceStarting: ['resourceName'], gameEventTriggered: ['eventName', 'eventArgs'], entityCreated: ['entity'],
  entityCreating: ['entity'], entityRemoved: ['entity'], explosionEvent: ['sender', 'explosion'], weaponDamageEvent: ['sender', 'damageData'],
  playerSpawned: ['spawnInfo'], chatMessage: ['source', 'author', 'message'], populationPedCreating: ['x', 'y', 'z', 'model', 'setters'],
  playerEnteredScope: ['scopeData'], playerLeftScope: ['scopeData'], startProjectileEvent: ['sender', 'projectile'], removeWeaponEvent: ['sender', 'weaponData'],
  'esx:playerLoaded': ['xPlayer', 'isNew'], 'esx:setJob': ['job'], 'esx:onPlayerDeath': ['deathData'], 'esx:playerDropped': ['playerId', 'reason'],
  'esx:setPlayerData': ['key', 'value'], 'esx:setAccountMoney': ['account'], 'esx:addInventoryItem': ['item', 'count'], 'esx:removeInventoryItem': ['item', 'count'],
  'QBCore:Client:OnJobUpdate': ['jobInfo'], 'QBCore:Player:SetPlayerData': ['playerData'], 'QBCore:Client:SetDuty': ['onDuty'], 'QBCore:Client:OnGangUpdate': ['gangInfo'],
  'QBCore:Server:PlayerLoaded': ['Player'], 'QBCore:Client:UpdateObject': [], 'baseevents:onPlayerDied': ['killerType', 'deathCoords'],
  'baseevents:onPlayerKilled': ['killerId', 'deathData'], 'baseevents:enteredVehicle': ['vehicle', 'seat', 'displayName', 'netId'],
  'baseevents:leftVehicle': ['vehicle', 'seat', 'displayName', 'netId'], 'vRP:playerSpawn': ['user_id', 'source', 'first_spawn'], 'vRP:playerLeave': ['user_id', 'source'],
  'vRP:playerJoin': ['user_id', 'source', 'name', 'last_login'], 'vRP:playerJoinGroup': ['user_id', 'group', 'groupType'], 'vRP:playerLeaveGroup': ['user_id', 'group', 'groupType'],
  playerConnect: ['user_id', 'source'], playerDisconnect: ['user_id', 'source'], CharacterChosen: ['Passport', 'source'], Disconnect: ['Passport', 'source'],
  'QBCore:Client:OnPlayerLoaded': [], 'QBCore:Client:OnPlayerUnload': [], 'ox:playerLoaded': ['playerId'], 'txAdmin:events:scheduledRestart': ['eventData'],
};
const CALLBACKS = {
  RegisterCommand: ['source', 'args', 'rawCommand'], RegisterNUICallback: ['data', 'cb'], RegisterServerCallback: ['source', 'cb'], RegisterClientCallback: ['cb'],
  CreateCallback: ['source', 'cb'], TriggerServerCallback: ['result'], TriggerCallback: ['result'], CreateUseableItem: ['source', 'item'], RegisterUsableItem: ['source', 'item'],
  PerformHttpRequest: ['statusCode', 'body', 'headers'], SpawnVehicle: ['vehicle'], SpawnLocalVehicle: ['vehicle'], SpawnObject: ['object'], fetchAll: ['rows'],
  onPlayerInOut: ['isPointInside', 'point'], onPointInOut: ['isPointInside', 'point'], Open: ['data', 'menu'], fetchScalar: ['value'], execute: ['affectedRows'], insert: ['insertId'], AddStateBagChangeHandler: ['bagName', 'key', 'value'], RegisterRawNuiCallback: ['request', 'respond'],
};
// Fields of option tables (ox_target, qb-target, ox_lib, ESX menus) that hold a callback.
const FIELDS = {
  onSelect: ['data'], canInteract: ['entity', 'distance', 'coords'], action: ['entity'], onEnter: ['self'], onExit: ['self'], inside: ['self'], nearby: ['self'],
};
// What a parameter is when it is passed on to these members.
const OWNERS = {
  xPlayer: { getMoney: 5, addMoney: 5, removeMoney: 5, getAccount: 5, addAccountMoney: 5, removeAccountMoney: 5, getInventoryItem: 5, addInventoryItem: 5,
    removeInventoryItem: 5, getIdentifier: 4, showNotification: 4, setJob: 4, getJob: 4, getGroup: 4, triggerEvent: 4, canCarryItem: 4, identifier: 1, getName: 1 },
  Player: { Functions: 4, PlayerData: 5 },
  coords: { x: 1, y: 1, z: 1 },
};
const MEMBERS = {};
for (const owner of Object.keys(OWNERS)) for (const m of Object.keys(OWNERS[owner])) (MEMBERS[m] = MEMBERS[m] || []).push([owner, OWNERS[owner][m]]);

// ---- rules --------------------------------------------------------------------------------------------------------------

// What a name like "esx_society:getEmployees" or "garage:server:isOwner" asks for: employees, isOwner
function askedFor(event) {
  const last = event && event.split(/[:/]/).pop(), name = last && camel(last);
  if (!name) return null;
  if (/^(?:is|has|can|should|are|does)[A-Z]/.test(name)) return name;
  const m = splitVerb(name);
  return m && m[1] && /^(?:get|fetch|request|load|receive|query|retrieve|find)$/.test(m[0]) ? camel(m[1]) : null;
}

// "admin:client:setDuty" with one parameter: duty. An event that updates something may send only a part of it, so "update" is not enough.
function eventValue(event, f) {
  const m = f.params.length === 1 && /^(?:set|sync|receive)([A-Z]\w*?)(?:Client|Server|State)?$/.exec(camel(event.split(/[:/]/).pop()) || '');
  return m ? camel(m[1]) : null;
}

// "hud:Exp", "HUD:Thirst": the event brings what it is called. A name that says what happens ("spawned", "openMenu") tells nothing.
const HAPPENS = /^(?:on|after|before|when|client|server|event|callback|main|start|init|test|data|menu|response|result)(?![a-z])|(?:ed|ing|Change|Response|Result|Event)$/i;
function eventNoun(event, f) {
  const name = f.params.length === 1 && event.includes(':') && camel(event.split(':').pop());
  return name && name.length > 2 && name.length < 16 && !HAPPENS.test(name) && !ACTION.test(name) && !splitVerb(name) && !/^[a-z]+[A-Z]/.test(name) ? name : null;
}

// ---- databases -----------------------------------------------------------------------------------------------------------

// oxmysql, mysql-async, ghmattimysql: one word says what comes back, "Sync", "_async" and "await" only how
const DATABASE = /(?:^|\.)(?:oxmysql|ghmattimysql|mysql|mysql-async)(?:\.|$)/i;
const ANSWERS = { query: 'rows', fetch: 'rows', fetchall: 'rows', rawexecute: 'rows', single: 'row', scalar: 'value', fetchscalar: 'value', insert: 'insertId', update: 'affectedRows',
  execute: 'affectedRows', transaction: 'success' };

/** [name, alternatives] of what a database call gives back or hands to its callback, null for other calls. */
function answer(n, path, call) {
  const whole = call.t === 'method' ? `${n.global(call.o)}.${call.name}` : path;
  if (!DATABASE.test(whole)) return null;
  const kind = whole.toLowerCase().split(/[._]/).filter(w => !/^(?:sync|async|await)$/.test(w)).pop().replace(/a?sync$/, '');
  if (!has(ANSWERS, kind)) return null;
  const query = SQL.selected(n.constant(call.a[0]) || '');
  if (ANSWERS[kind] === 'value') return query && query.column ? [camel(query.column), ['value']] : ['value', ['result']];
  return ANSWERS[kind] === 'affectedRows' && query ? ['rows', ['result']] : [ANSWERS[kind], ['result']];
}

// "addMoney" for xPlayer.addMoney(...) and xPlayer:addMoney(...)
function lastName(call) {
  if (call.t === 'method') return call.name;
  if (!call.f) return null;
  return call.f.t === 'index' ? str(call.f.k) : call.f.t === 'global' ? call.f.v : null;
}

// Second choice for the name of an entity's property: vehicleCoords, targetCoords, playerCoords
function ownersName(n, name, x, depth) {
  const d = x && n.describe(x, 0, depth + 1);
  if (!d || !d.n || d.s < 45 || d.n.length > 16) return null;
  const local = x.t === 'call' && n.global(x.f) === 'PlayerPedId' || (x.t === 'local_' && d.n === 'ped');
  return [glue(local ? 'player' : d.n.replace(/(?<=[a-z])Ped$/, ''), cap(name))];
}
const ALTERNATIVES = { ped: ['playerPed'], vehicle: ['veh'], xPlayer: ['xTarget'], Player: ['Target'], user_id: ['nuser_id', 'target_id'], identity: ['nidentity'] };

/** { n, s, k, alt } for the i-th result of a call, undefined when nothing special is known about the function. */
function result(n, D, path, call, i, depth) {
  const a = call.a, last = lastName(call);
  if (path === 'module') { // module("vrp", "lib/Tunnel")
    const file = a.map(str).filter(Boolean).pop(), name = file && file.split('/').pop();
    return i ? null : D(name && /^[A-Za-z_]\w*$/.test(name) ? name : 'module', 92, 'table');
  }
  if (path === 'Proxy.getInterface') return D(str(a[0]) && /^[A-Za-z_]\w*$/.test(str(a[0])) ? str(a[0]) : 'interface', 92, 'table');
  if (path === 'Tunnel.getInterface') return D((str(a[0]) === 'vRP' ? 'vRP' : 'v') + (n.server ? 'client' : 'server')[str(a[0]) === 'vRP' ? 'toString' : 'toUpperCase'](), 90, 'table');
  const asked = answer(n, path, call);
  if (asked) return i ? null : D(asked[0], 84, 'any', asked[1]);
  if (path === 'lib.callback.await') return D(askedFor(str(a[0])) || (i ? null : 'result'), 76, 'any', ['result']);
  if (path === 'GetEntityCoords') return i ? null : D('coords', 78, 'vector', ownersName(n, 'coords', a[0], depth));
  if (path === 'GetEntityHeading' || path === 'GetEntityModel' || path === 'GetEntityHealth' || path === 'GetEntitySpeed') {
    const name = camel(path.slice(9));
    return i ? null : D(name, 78, 'number', ownersName(n, name, a[0], depth));
  }
  if (path === 'GetPedInVehicleSeat' && a[1] && a[1].t === 'un' && a[1].e.v === 1) return i ? null : D('driver', 78, 'number', ['occupant']);
  if (n.fivem && last && has(VRP, last)) {
    const name = Array.isArray(VRP[last]) ? VRP[last][i] : i ? null : VRP[last];
    return name ? D(name, 84, 'any', ALTERNATIVES[name]) : null;
  }
  return undefined;
}

/** Name for the i-th argument of a call, beyond the table above. */
function argument(path, call, i, n) {
  if (has(ARGS, path)) return ARGS[path][i];
  const last = lastName(call);
  if (n.fivem && last) {
    if (has(LAST_ARGS, last)) return LAST_ARGS[last][i];
    if (USER_FIRST.test(last)) return i ? (USER_REST[last] || [])[i - 1] : 'user_id';
  }
  const m = n.fivem && i === 0 && NOUN_ARG.exec(path);
  return m ? m[1].toLowerCase() : undefined;
}

/** Parameter names of a function that is argument i of a call. */
function params(n, path, call, i, f) {
  const first = str(call.a[0]), last = lastName(call);
  if (path === 'TriggerEvent' && first) { // the other script calls back: TriggerEvent("esx_addonaccount:getSharedAccount", name, function(account)
    const asked = askedFor(first);
    return first === 'esx:getSharedObject' ? ['obj'] : asked ? [camel(asked.replace(/^shared(?=[A-Z])/, ''))] : null;
  }
  if (/^(?:TriggerServerCallback|TriggerCallback)$/.test(last || '') || path === 'lib.callback') return [askedFor(first) || 'result'];
  if (path === 'lib.onCache' && first) return [camel(first)];
  const asked = answer(n, path, call);
  if (asked) return [asked[0]];
  if (/^(?:RegisterNetEvent|RegisterServerEvent|AddEventHandler|RegisterClientEvent)$/.test(path) && i === 1 && first && !has(EVENTS, first)) {
    const name = eventValue(first, f), noun = name ? null : eventNoun(first, f);
    return name ? [name] : noun ? Object.assign([noun], { score: 60 }) : null;
  }
  return null;
}

/** Name of a function by the call that gets it, with the score. */
function handler(n, path, call) {
  const first = str(call.a[0]), last = lastName(call);
  if (path === 'exports' && first) return [camel(first), 80];
  if (/^(?:RegisterServerCallback|CreateCallback|RegisterClientCallback)$/.test(last || '') && first) return [camel(first.split(/[:/]/).pop()), 78];
  return null;
}

// ---- what a function is for ----------------------------------------------------------------------------------------------------

// Natives that belong together: a function (of at most so many calls) that uses all of them does this.
const HABITS = [
  { name: 'drawText3D', all: [/^(?:World3dToScreen2d|GetScreenCoordFromWorldCoord|SetDrawOrigin)$/, /^(?:DrawText|EndTextCommandDisplayText)$/], most: 40, alt: ['draw3DText'] },
  { name: 'loadModel', all: [/^RequestModel$/, /^HasModelLoaded$/], most: 14, alt: ['requestModel'] },
  { name: 'loadAnimDict', all: [/^RequestAnimDict$/, /^HasAnimDictLoaded$/], most: 10, alt: ['requestAnimDict'] },
  { name: 'loadParticles', all: [/^RequestNamedPtfxAsset$/, /^HasNamedPtfxAssetLoaded$/], most: 10 },
  { name: 'requestControl', all: [/^NetworkRequestControlOfEntity$/, /^NetworkHasControlOfEntity$/], most: 14 },
  { name: 'castRay', all: [/^Start\w*ShapeTest\w+$/, /^GetShapeTestResult\w*$/], most: 20, alt: ['rayCast'] },
  { name: 'teleportToWaypoint', all: [/^(?:GetFirstBlipInfoId|IsWaypointActive)$/, /^Set(?:Entity|Ped)Coords\w*$/], most: 40 },
  { name: 'getKeyboardInput', all: [/^DisplayOnscreenKeyboard$/, /^GetOnscreenKeyboardResult$/], most: 20, alt: ['getTextInput'] },
  { name: 'notify', all: [/^(?:DrawNotification|EndTextCommandThefeedPost\w*)$/], most: 8, alt: ['showNotification'] },
  { name: 'showHelpText', all: [/^(?:DisplayHelpTextThisFrame|EndTextCommandDisplayHelp)$/], most: 8, alt: ['showHelpNotification'] },
];

/** [name, alternatives] for a function that is known by the natives it calls, or null. */
function habit(paths) {
  const found = HABITS.find(h => paths.length <= h.most && h.all.every(re => paths.some(p => re.test(p))));
  return found ? [found.name, found.alt || null] : null;
}

const table = (e, key) => (e && e.t === 'table' ? str((e.it.find(it => str(it.k) === key) || {}).v) : null);

/** ESX.UI.Menu.Open("default", resource, "shop", ...) -> openShopMenu, lib.showContext("garage_menu") -> openGarageMenu; null for other calls */
function opensMenu(path, call) {
  let what = null;
  if (/^ESX\.UI\.Menu\.Open$/.test(path)) what = str(call.a[2]) || table(call.a[3], 'title');
  else if (path === 'lib.showContext') what = str(call.a[0]);
  else if (!/(?:^|\.)openMenu$/.test(path) && !(call.t === 'method' && /^openMenu$/i.test(call.name))) return null;
  const noun = what && camel(what.replace(/[_\s-]*menu$/i, ''));
  return noun && noun.length <= 20 ? `open${cap(noun)}Menu` : 'openMenu';
}

module.exports = { habit, opensMenu, RESULTS, LAST, FRAMEWORK, ARGS, EVENTS, CALLBACKS, FIELDS, MEMBERS, ALTERNATIVES, singular, result, argument, params, handler };
