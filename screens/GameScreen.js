import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ScrollView, Image, useWindowDimensions } from 'react-native';
import io from 'socket.io-client';

const BACKEND_URL = 'http://192.168.1.65:3000'; 

// Load Assets
const ASSETS = {
  role_liberal: require('../assets/Roles/Role_Liberal.jpg'),
  role_fascist: require('../assets/Roles/Role_Facist.jpg'),
  role_hitler: require('../assets/Roles/Role_Hitler.jpg'),
  board_liberal: require('../assets/Boards/Board_Liberal.jpg'),
  board_fascist: require('../assets/Boards/Board_Facist.jpg'),
  draw_pile: require('../assets/Piles/Draw_pile.jpg'),
  discard_pile: require('../assets/Piles/Discard_pile.jpg'),
  president: require('../assets/Election/President.jpg'),
};

export default function GameScreen({ route }) {
  const { username, roomId } = route.params;
  const [gameState, setGameState] = useState(null);
  const [socket, setSocket] = useState(null);
  const { width, height } = useWindowDimensions();

  useEffect(() => {
    const newSocket = io(BACKEND_URL);
    setSocket(newSocket);

    newSocket.emit('join_room', { roomId, username });
    newSocket.on('game_update', (state) => setGameState(state));

    return () => newSocket.disconnect();
  }, [roomId, username]);

  const startGame = () => {
    if (socket) socket.emit('start_game', roomId);
  };

  if (!gameState) {
    return (
      <View style={styles.container}>
        <Text style={styles.text}>Connecting to Room {roomId}...</Text>
      </View>
    );
  }

  const myPlayer = gameState.players.find(p => p.username === username);
  const hitlerPlayer = gameState.players.find(p => p.role === 'hitler');
  const presidentPlayer = gameState.state === 'playing' ? gameState.players[gameState.presidentIndex] : null;

  const getRoleImage = (role) => {
    if (role === 'liberal') return ASSETS.role_liberal;
    if (role === 'fascist') return ASSETS.role_fascist;
    if (role === 'hitler') return ASSETS.role_hitler;
    return null;
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={{ paddingBottom: 50 }}>
      {/* HEADER */}
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 15 }}>
        <Text style={styles.title}>Room: {roomId}</Text>
        <Text style={styles.subtitle}>Players: {gameState.players.length}/10</Text>
      </View>
      
      {/* LOBBY SECTION */}
      {gameState.state === 'waiting' && (
        <View style={styles.playersContainer}>
          {gameState.players.map(item => (
              <View key={item.id} style={styles.playerRow}>
                  <Text style={styles.playerItem}>- {item.username}</Text>
              </View>
          ))}
          {gameState.players.length >= 1 ? (
             <TouchableOpacity style={[styles.button, { marginTop: 20 }]} onPress={startGame}>
               <Text style={styles.buttonText}>Start Game</Text>
             </TouchableOpacity>
          ) : (
             <Text style={[styles.text, { marginTop: 20 }]}>Waiting for players...</Text>
          )}
        </View>
      )}
      
      {/* GAME BOARD SECTION */}
      {gameState.state === 'playing' && (
        <View style={styles.gameContainer}>
          
          {/* BOARDS COLUMN */}
          <View style={{ flexDirection: 'column', width: '100%' }}>
            {/* LIBERAL BOARD TOP */}
            <View style={{ width: '100%', alignItems: 'center', marginBottom: 20 }}>
               <View style={{ width: width * 0.95, height: width * 0.28, justifyContent: 'center', alignItems: 'center', marginBottom: 5 }}>
                 <Image source={ASSETS.board_liberal} style={{ width: width * 0.28, height: width * 0.95, transform: [{ rotate: '-90deg' }] }} resizeMode="contain" />
               </View>
               <Text style={styles.boardOverlayTextBlue}>Liberal Enacted: {gameState.liberalPolicies} / 5</Text>
            </View>

            {/* FASCIST BOARD BOTTOM */}
            <View style={{ width: '100%', alignItems: 'center' }}>
               <View style={{ width: width * 0.95, height: width * 0.28, justifyContent: 'center', alignItems: 'center', marginBottom: 5 }}>
                 <Image source={ASSETS.board_fascist} style={{ width: width * 0.28, height: width * 0.95, transform: [{ rotate: '-90deg' }] }} resizeMode="contain" />
               </View>
               <Text style={styles.boardOverlayTextRed}>Fascist Enacted: {gameState.fascistPolicies} / 6</Text>
               <Text style={{ color: '#333', fontWeight: 'bold' }}>Election Tracker: {gameState.electionTracker} / 3</Text>
            </View>
          </View>
          
          {/* CARDS AND ROLE GRID ROW */}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', width: '100%', marginTop: 20 }}>
              
              {/* PILES (LEFT SIDE) */}
              <View style={{ width: '48%', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-start' }}>
                  <Text style={styles.sectionTitle}>Decks</Text>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-around', width: '100%' }}>
                    <View style={styles.pileBox}>
                      <Image source={ASSETS.draw_pile} style={styles.pileImage} />
                      <Text style={styles.pileValue}>Draw: {gameState.deck?.length || 0}</Text>
                    </View>
                    <View style={styles.pileBox}>
                      <Image source={ASSETS.discard_pile} style={styles.pileImage} />
                      <Text style={styles.pileValue}>Discard: {gameState.discard?.length || 0}</Text>
                    </View>
                  </View>
                  
                  {/* President Indicator */}
                  <View style={{ marginTop: 20, alignItems: 'center' }}>
                      <Text style={{ fontSize: 16, fontWeight: 'bold', color: '#555', marginBottom: 5 }}>Current President:</Text>
                      {presidentPlayer ? (
                        <View style={{ alignItems: 'center' }}>
                            <Image source={ASSETS.president} style={{ width: 120, height: 40 }} resizeMode="contain" />
                            <Text style={{ fontSize: 18, fontWeight: 'bold', color: '#8B0000', marginTop: 5 }}>{presidentPlayer.username}</Text>
                        </View>
                      ) : (
                        <Text>None Assigned</Text>
                      )}
                  </View>
              </View>

              {/* IDENTITY (RIGHT SIDE) */}
              <View style={{ width: '48%', alignItems: 'center' }}>
                  <Text style={styles.sectionTitle}>Your Identity</Text>
                  <View style={styles.roleCardWrapper}>
                    {myPlayer?.role && (
                        <Image source={getRoleImage(myPlayer.role)} style={{ width: width * 0.25, height: width * 0.35 }} resizeMode="contain" />
                    )}
                    
                    {myPlayer?.role === 'fascist' && hitlerPlayer && (
                        <Text style={styles.fascistInfo}>Hitler is: {hitlerPlayer.username}</Text>
                    )}
                  </View>
              </View>
          </View>

        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 20, backgroundColor: '#FDFBF7' },
  text: { color: '#555', fontSize: 16 },
  title: { fontSize: 26, fontWeight: 'bold', color: '#8B0000', fontFamily: 'Georgia' },
  subtitle: { fontSize: 18, fontWeight: 'bold', color: '#333' },
  
  playersContainer: {
    padding: 15, backgroundColor: '#FFF', borderRadius: 8,
    borderWidth: 1, borderColor: '#EEE', elevation: 2
  },
  playerRow: { flexDirection: 'row', alignItems: 'center', marginVertical: 4 },
  playerItem: { color: '#333', fontSize: 16, fontWeight: '500' },
  
  button: { backgroundColor: '#8B0000', padding: 15, borderRadius: 8, alignItems: 'center' },
  buttonText: { color: '#FFF', fontSize: 18, fontWeight: 'bold' },
  
  gameContainer: { marginTop: 5 },
  sectionTitle: { fontSize: 22, fontWeight: 'bold', color: '#8B0000', marginBottom: 10, fontFamily: 'Georgia' },
  
  boardOverlayTextBlue: { color: '#2A75D3', fontSize: 16, fontWeight: 'bold', marginTop: 5 },
  boardOverlayTextRed: { color: '#C62828', fontSize: 16, fontWeight: 'bold', marginTop: 5 },
  
  pileBox: { alignItems: 'center' },
  pileImage: { width: 80, height: 110, borderRadius: 8, borderWidth: 1, borderColor: '#CCC' },
  pileValue: { color: '#333', fontSize: 16, fontWeight: 'bold', marginTop: 8 },
  
  roleCardWrapper: { alignItems: 'center', backgroundColor: '#FFF', padding: 15, borderRadius: 10, borderWidth: 1, borderColor: '#EEE' },
  fascistInfo: { color: '#C62828', marginTop: 15, fontSize: 16, fontWeight: 'bold' }
});
