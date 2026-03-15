require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const mongoose = require('mongoose');
const User = require('./server/models/User');

async function seedDatabase() {
  try {
    console.log('Connecting to MongoDB...', process.env.MONGODB_URI);
    await mongoose.connect(process.env.MONGODB_URI, { useNewUrlParser: true, useUnifiedTopology: true });
    
    console.log('Connected!');
    
    // Create a sample user
    const sampleUser = {
      name: 'Ankit Sharma',
      email: 'ankitkumar724310@gmail.com', // Replace with user's actual email or a test email
      password: 'password123'
    };

    // Check if user already exists
    const existingUser = await User.findOne({ email: sampleUser.email });
    
    if (existingUser) {
      console.log('User already exists in database:', existingUser.email);
    } else {
      console.log('Creating sample user...');
      const user = await User.create(sampleUser);
      console.log('✅ Successfully created sample user!');
      console.log('User ID:', user._id);
      console.log('Name:', user.name);
      console.log('Email:', user.email);
    }
    
    mongoose.connection.close();
    console.log('Database connection closed.');
  } catch (error) {
    console.error('Error seeding database:', error);
    mongoose.connection.close();
  }
}

seedDatabase();
