// Only type-checked: a CommonJS bot must be able to pass its client to the player
import discord = require('discord.js');
import jukebox = require('@jadestudios/jukebox');

const createPlayer = (client: discord.Client) => new jukebox.Player(client);
const guildOf = (queue: jukebox.Queue): discord.Guild => queue.guild;

export = { createPlayer, guildOf };
