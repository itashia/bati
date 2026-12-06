<?php
use Illuminate\Support\Facades\Schema;
return new class {
    public function up(): void {
        Schema::create('users', function ($table) {
            $table->id();
            $table->string('email')->unique();
            $table->timestamps();
        });
        Schema::create('profiles', function ($table) {
            $table->id();
            $table->foreignId('user_id')->constrained();
            $table->string('bio')->nullable();
        });
    }
};
