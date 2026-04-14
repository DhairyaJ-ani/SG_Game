import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, FlatList, TouchableOpacity, ScrollView } from 'react-native';
import io from 'socket.io-client';

const BACKEND_URL = 'http://192.168.1.65:3000'; // Change to your IP if testing on physical device

export default function GameScreen({ route }) {
  const { username, roomId } = route.params;
  const [gameState, setGameState] = useState(null);
  const [socket, setSocket] = useState(null);

  useEffect(() => {
    const newSocket = io(BACKEND_URL);
    setSocket(newSocket);

    newSocket.emit('join_room', { roomId, username });

    newSocket.on('game_update', (state) => {
      setGameState(state);
    });

    return () => {
      newSocket.disconnect();
    };
  }, [roomId, username]);

  const startGame = () => {
    if (socket) {
      socket.emit('start_game', roomId);
    }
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

  return (
    <ScrollView style={styles.container}>
      <Text style={styles.title}>Room: {roomId}</Text>
      
      <View style={styles.playersContainer}>
        <Text style={styles.subtitle}>Players ({gameState.players.length}/10):</Text>
        {gameState.players.map(item => (
            <Text key={item.id} style={styles.playerItem}>
                - {item.username} 
                {presidentPlayer && presidentPlayer.username === item.username ? ' 🏛️ (President)' : ''}
            </Text>
        ))}
      </View>

      {gameState.state === 'waiting' && gameState.players.length >= 1 && (
        <TouchableOpacity style={styles.button} onPress={startGame}>
          <Text style={styles.buttonText}>Start Game</Text>
        </TouchableOpacity>
      )}
      
      {gameState.state === 'waiting' && gameState.players.length < 1 && (
        <Text style={styles.text}>Waiting for at least 1 player to start...</Text>
      )}
      
      {gameState.state === 'playing' && (
        <View style={styles.gameContainer}>
          <Text style={styles.sectionTitle}>Game Board</Text>
          
          <View style={styles.boardCard}>
             <View style={styles.policyRow}>
               <Text style={styles.liberalText}>Liberal Policies</Text>
               <Text style={styles.liberalCount}>{gameState.liberalPolicies} / 5</Text>
             </View>
             <View style={styles.policyRow}>
               <Text style={styles.fascistText}>Fascist Policies</Text>
               <Text style={styles.fascistCount}>{gameState.fascistPolicies} / 6</Text>
             </View>
             <Text style={styles.boardInfo}>Election Tracker: {gameState.electionTracker} / 3</Text>
          </View>

          <View style={styles.pileContainer}>
            <View style={styles.pileBox}>
               <Text style={styles.pileLabel}>Draw Pile</Text>
               <Text style={styles.pileValue}>{gameState.deck?.length || 0}</Text>
            </View>
            <View style={styles.pileBox}>
               <Text style={styles.pileLabel}>Discard</Text>
               <Text style={styles.pileValue}>{gameState.discard?.length || 0}</Text>
            </View>
          </View>

          <View style={styles.roleCard}>
            <Text style={styles.roleHeader}>Your Secret Role</Text>
            <Text style={[styles.roleValue, myPlayer?.role === 'fascist' || myPlayer?.role === 'hitler' ? styles.redText : styles.blueText]}>
              {myPlayer?.role ? myPlayer.role.toUpperCase() : 'UNKNOWN'}
            </Text>
            
            {myPlayer?.role === 'fascist' && hitlerPlayer && (
               <Text style={styles.fascistInfo}>⚠️ Hitler is: {hitlerPlayer.username}</Text>
            )}
             {myPlayer?.role === 'hitler' && gameState.players.length <= 6 && (
               <Text style={styles.fascistInfo}>⚠️ Your fascists are: {gameState.players.filter(p => p.role === 'fascist').map(f => f.username).join(', ')}</Text>
            )}
          </View>
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    padding: 20,
    backgroundColor: '#FDFBF7', // Ivory / Paper textue color
  },
  title: {
    fontSize: 26,
    fontWeight: 'bold',
    color: '#8B0000',
    marginBottom: 10,
    fontFamily: 'Georgia',
  },
  subtitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: '#333333',
    marginBottom: 10,
  },
  text: {
    color: '#555555',
    fontSize: 16,
  },
  playersContainer: {
    marginBottom: 20,
    padding: 10,
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#EEEEEE',
    shadowColor: '#000',
    shadowOpacity: 0.05,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  playerItem: {
    color: '#333333',
    paddingVertical: 5,
    fontSize: 16,
  },
  button: {
    backgroundColor: '#8B0000',
    padding: 15,
    borderRadius: 8,
    alignItems: 'center',
    marginBottom: 20,
    shadowColor: '#000',
    shadowOpacity: 0.1,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  buttonText: {
    color: '#FFF',
    fontSize: 18,
    fontWeight: 'bold',
  },
  gameContainer: {
    marginTop: 10,
    paddingBottom: 40,
  },
  sectionTitle: {
    fontSize: 22,
    fontWeight: 'bold',
    color: '#8B0000',
    marginBottom: 10,
    fontFamily: 'Georgia',
  },
  boardCard: {
    backgroundColor: '#FFFFFF',
    padding: 15,
    borderRadius: 10,
    marginBottom: 15,
    borderWidth: 1,
    borderColor: '#DDDDDD',
    shadowColor: '#000',
    shadowOpacity: 0.05,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  policyRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 10,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderColor: '#EEEEEE',
  },
  liberalText: {
    color: '#2A75D3', // Crisp blue
    fontSize: 18,
    fontWeight: 'bold',
  },
  liberalCount: {
    color: '#2A75D3',
    fontSize: 18,
    fontWeight: 'bold',
  },
  fascistText: {
    color: '#C62828', // Scarlet Red
    fontSize: 18,
    fontWeight: 'bold',
  },
  fascistCount: {
    color: '#C62828',
    fontSize: 18,
    fontWeight: 'bold',
  },
  boardInfo: {
    color: '#666666',
    fontSize: 14,
    textAlign: 'center',
    marginTop: 5,
    fontWeight: '500',
  },
  pileContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 20,
  },
  pileBox: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    marginHorizontal: 5,
    padding: 15,
    borderRadius: 8,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#DDDDDD',
    shadowColor: '#000',
    shadowOpacity: 0.05,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  pileLabel: {
    color: '#666666',
    fontSize: 14,
    fontWeight: '600',
  },
  pileValue: {
    color: '#333333',
    fontSize: 24,
    fontWeight: 'bold',
    marginTop: 5,
  },
  roleCard: {
    backgroundColor: '#FFFFFF',
    borderWidth: 2,
    borderColor: '#8B0000',
    padding: 20,
    borderRadius: 10,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.1,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  roleHeader: {
    color: '#555555',
    fontSize: 16,
    marginBottom: 5,
    fontWeight: '600',
  },
  roleValue: {
    fontSize: 32,
    fontWeight: 'bold',
    letterSpacing: 2,
  },
  redText: {
    color: '#C62828',
  },
  blueText: {
    color: '#2A75D3',
  },
  fascistInfo: {
    color: '#C62828',
    marginTop: 10,
    fontSize: 16,
    fontWeight: '600',
  }
});
