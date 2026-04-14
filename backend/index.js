require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const mongoose = require('mongoose');
const Game = require('./models/Game');

const app = express();
const server = http.createServer(app);

app.use(cors());
app.use(express.json());

const io = new Server(server, {
  cors: {
    origin: '*',
  }
});

const PORT = process.env.PORT || 3000;
const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/secrethitler';

mongoose.connect(MONGO_URI)
  .then(() => console.log('MongoDB connected!'))
  .catch(err => console.error('MongoDB connection error:', err));

// Helper: Init Deck
function createDeck() {
  const deck = [];
  for(let i=0; i<6; i++) deck.push('liberal');
  for(let i=0; i<11; i++) deck.push('fascist');
  // Shuffle
  return deck.sort(() => Math.random() - 0.5);
}

// Helper: Assign roles
function assignRoles(players) {
  const count = players.length;
  let numFascists = 1;
  if(count >= 7 && count <= 8) numFascists = 2;
  if(count >= 9 && count <= 10) numFascists = 3;

  const roles = ['hitler'];
  for(let i=0; i<numFascists && roles.length < count; i++) roles.push('fascist');
  while(roles.length < count) roles.push('liberal');

  roles.sort(() => Math.random() - 0.5);
  
  players.forEach((p, index) => {
    p.role = roles[index] || 'liberal';
  });
}

io.on('connection', (socket) => {
    console.log('User connected:', socket.id);

    socket.on('join_room', async ({ roomId, username }) => {
        try {
            let game = await Game.findOne({ roomId });
            if (!game) {
                game = new Game({ roomId, deck: createDeck() });
            }
            
            // Check if player is already in
            if (!game.players.find(p => p.username === username)) {
                game.players.push({ id: socket.id, username });
                await game.save();
            } else {
                // Update socket ID on reconnect
                const player = game.players.find(p => p.username === username);
                player.id = socket.id;
                await game.save();
            }

            socket.join(roomId);
            io.to(roomId).emit('game_update', game);
        } catch (err) {
            console.error(err);
        }
    });

    socket.on('start_game', async (roomId) => {
        try {
            const game = await Game.findOne({ roomId });
            if (game && game.players.length >= 1 && game.state === 'waiting') {
                assignRoles(game.players);
                game.state = 'playing';
                game.presidentIndex = Math.floor(Math.random() * game.players.length);
                game.chancellorId = game.players[0].id; // Mock chancellor for instant testing
                game.phase = 'legislative_president';
                await game.save();
                io.to(roomId).emit('game_update', game);
            }
        } catch(err) {
            console.error(err);
        }
    });

    socket.on('draw_policies', async (roomId) => {
        try {
            const game = await Game.findOne({ roomId });
            if (game && game.phase === 'legislative_president') {
                if(game.deck.length < 3) {
                    game.deck.push(...game.discard);
                    game.discard = [];
                    game.deck.sort(() => Math.random() - 0.5);
                }
                game.presidentCards = game.deck.splice(0, 3);
                await game.save();
                io.to(roomId).emit('game_update', game);
            }
        } catch (err) { console.error(err); }
    });

    socket.on('president_discard', async ({roomId, cardIndex}) => {
        try {
            const game = await Game.findOne({ roomId });
            if (game && game.phase === 'legislative_president') {
                const discarded = game.presidentCards.splice(cardIndex, 1)[0];
                game.discard.push(discarded);
                game.chancellorCards = [...game.presidentCards];
                game.presidentCards = [];
                game.phase = 'legislative_chancellor';
                await game.save();
                io.to(roomId).emit('game_update', game);
            }
        } catch (err) { console.error(err); }
    });

    socket.on('chancellor_discard', async ({roomId, cardIndex}) => {
        try {
            const game = await Game.findOne({ roomId });
            if (game && game.phase === 'legislative_chancellor') {
                const discarded = game.chancellorCards.splice(cardIndex, 1)[0];
                game.discard.push(discarded);
                
                const enacted = game.chancellorCards[0];
                if(enacted === 'liberal') game.liberalPolicies++;
                else game.fascistPolicies++;
                
                game.chancellorCards = [];
                game.phase = 'legislative_president';
                game.presidentIndex = (game.presidentIndex + 1) % game.players.length;
                await game.save();
                io.to(roomId).emit('game_update', game);
            }
        } catch (err) { console.error(err); }
    });

    socket.on('disconnect', () => {
        console.log('User disconnected:', socket.id);
    });
});

server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on port ${PORT}`);
});
